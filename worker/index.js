/**
 * Gecret Worker — sending-side API + scheduled cleanup.
 *
 * Privacy rules enforced here:
 * - Nothing is ever logged (no console.* calls, no request/bodies/IPs/tokens).
 * - No cookies, sessions, Authorization headers or user agents are read or stored.
 * - /api/submit stores ciphertext, a UTC day (YYYY-MM-DD) and nothing about the sender.
 * - The sender IP is read from CF-Connecting-IP for one purpose only: as an input to
 *   HMAC-SHA256(RATE_LIMIT_SECRET, ...) which produces opaque bucket keys. The raw IP
 *   never leaves memory and is never stored or logged.
 *
 * Routing: wrangler.jsonc sets assets.run_worker_first to ["/api/*"], so static assets
 * (including the SPA fallback for /to/<handle>) are served without invoking this Worker.
 */

const MAX_BODY_BYTES = 4096;
const EPHEMERAL_PUB_BYTES = 65; // raw uncompressed P-256 point (0x04 || X || Y)
const IV_BYTES = 12; // AES-GCM nonce
const GCM_TAG_BYTES = 16;
// Keep in sync with src/lib/crypto.js: padded plaintext buckets, plus the GCM tag.
const CIPHERTEXT_BYTES = [256, 512, 1024, 2048].map((size) => size + GCM_TAG_BYTES);
const HANDLE_RE = /^[a-z0-9_]{3,20}$/;
const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
// Rate limits — single source of truth (documented in README "API" section).
export const RATE_LIMITS = Object.freeze({
  perSenderPerDay: 30, // per (sender IP, owner) HMAC bucket, per UTC day
  perOwnerPerHour: 200, // per owner across all senders, per UTC hour
});
const RETENTION_DAYS = 30;
const DAY_MS = 86_400_000;
const textEncoder = new TextEncoder();

// Headers attached to every JSON response produced by the Worker
// (static asset responses get the same treatment from public/_headers).
const SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function errorJson(status, error, extraHeaders = {}) {
  return json({ error }, status, extraHeaders);
}

// Strict base64: canonical padding, standard alphabet, canonical trailing bits.
// Returns a Uint8Array, or null when the input is not valid base64.
export function decodeBase64(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096) return null;
  if (value.length % 4 !== 0) return null;
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return null;
  let binary;
  try {
    binary = atob(value);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  // Reject non-canonical trailing bits so each byte string has exactly one valid encoding.
  if (btoa(binary) !== value) return null;
  return bytes;
}

/**
 * Validate the shape of a submission body. Returns the normalized fields or null.
 * The server never sees plaintext; it only checks that the ciphertext envelope matches
 * the format produced by src/lib/crypto.js.
 */
export function parseSubmitPayload(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { handle, ephemeral_pub, iv, ciphertext } = data;
  if (typeof handle !== "string" || !HANDLE_RE.test(handle)) return null;

  const epk = decodeBase64(ephemeral_pub);
  if (!epk || epk.length !== EPHEMERAL_PUB_BYTES || epk[0] !== 0x04) return null;

  const ivBytes = decodeBase64(iv);
  if (!ivBytes || ivBytes.length !== IV_BYTES) return null;

  const ct = decodeBase64(ciphertext);
  if (!ct || !CIPHERTEXT_BYTES.includes(ct.length)) return null;

  return { handle, ephemeral_pub, iv, ciphertext };
}

const TOO_LARGE = Symbol("tooLarge");

// Read at most maxBytes of the request body. Never trust Content-Length alone:
// the stream is counted too, so chunked uploads cannot exceed the cap.
async function readBodyLimited(request, maxBytes) {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) return TOO_LARGE;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return TOO_LARGE;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

// Verify Turnstile server-side. We deliberately do NOT send remoteip: the sender's IP
// is not shared with anyone (Turnstile already sees the connection at Cloudflare's edge).
async function verifyTurnstile(secret, token) {
  if (typeof token !== "string" || token.length === 0 || token.length > 2048) return false;
  try {
    const response = await fetch(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret, response: token }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return false;
    const result = await response.json();
    return result?.success === true;
  } catch {
    return false; // fail closed
  }
}

export function utcDayString(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function retentionCutoffDay(nowMs) {
  return new Date(nowMs - RETENTION_DAYS * DAY_MS).toISOString().slice(0, 10);
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, textEncoder.encode(message));
  return Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Atomically increment a bucket, starting a fresh window if the old one expired.
// Returns true when the new count is still within the limit.
async function bumpBucket(db, bucket, limit, expiresAt, nowSec) {
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket, count, expires_at) VALUES (?, 1, ?)
       ON CONFLICT(bucket) DO UPDATE SET
         count = CASE WHEN expires_at <= ? THEN 1 ELSE count + 1 END,
         expires_at = CASE WHEN expires_at <= ? THEN ? ELSE expires_at END
       RETURNING count`,
    )
    .bind(bucket, expiresAt, nowSec, nowSec, expiresAt)
    .first();
  return Boolean(row) && row.count <= limit;
}

/**
 * Two limits, both keyed by HMAC outputs so the table never holds an IP or handle:
 *  1. RATE_LIMITS.perSenderPerDay per UTC day per (sender IP, owner) — bucket = HMAC(secret, ip + owner + day)
 *  2. RATE_LIMITS.perOwnerPerHour per hour per owner (across all senders) — safety valve for a single inbox
 */
async function withinRateLimits(env, request, ownerId, nowMs) {
  const nowSec = Math.floor(nowMs / 1000);
  const day = utcDayString(nowMs);
  const hour = new Date(nowMs).toISOString().slice(0, 13); // YYYY-MM-DDTHH (UTC)
  const dayExpires = Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000) + 86_400;
  const hourExpires = Math.floor(nowSec / 3600) * 3600 + 3600;

  // Used ONLY as HMAC input below. Never stored, never logged, never echoed.
  const ip = (request.headers.get("cf-connecting-ip") || "").trim() || "unknown";

  // Domain-separated messages. Newlines cannot appear in a header value, so the
  // concatenation is unambiguous.
  const dailyBucket = await hmacHex(env.RATE_LIMIT_SECRET, `daily:v1\n${ip}\n${ownerId}\n${day}`);
  const hourlyBucket = await hmacHex(env.RATE_LIMIT_SECRET, `hourly:v1\n${ownerId}\n${hour}`);

  // Daily check first: if it fails, the shared hourly bucket is left untouched.
  if (!(await bumpBucket(env.DB, dailyBucket, RATE_LIMITS.perSenderPerDay, dayExpires, nowSec))) return false;
  return bumpBucket(env.DB, hourlyBucket, RATE_LIMITS.perOwnerPerHour, hourExpires, nowSec);
}

async function handleGetOwner(rawHandle, env) {
  let handle;
  try {
    handle = decodeURIComponent(rawHandle).toLowerCase();
  } catch {
    return errorJson(404, "not_found");
  }
  if (!HANDLE_RE.test(handle)) return errorJson(404, "not_found");
  const owner = await env.DB.prepare(
    "SELECT display_name, blurb, public_key FROM owners WHERE handle = ? AND revoked = 0",
  )
    .bind(handle)
    .first();
  if (!owner) return errorJson(404, "not_found");
  return json({
    display_name: owner.display_name,
    blurb: owner.blurb ?? "",
    public_key: owner.public_key,
  });
}

async function handleSubmit(request, env) {
  const body = await readBodyLimited(request, MAX_BODY_BYTES);
  if (body === TOO_LARGE) return errorJson(413, "payload_too_large");
  if (!body) return errorJson(400, "invalid_request");

  let data;
  try {
    data = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return errorJson(400, "invalid_request");
  }
  const payload = parseSubmitPayload(data);
  if (!payload) return errorJson(400, "invalid_request");

  if (!env.TURNSTILE_SECRET || !env.RATE_LIMIT_SECRET) return errorJson(500, "server_error");

  // 1. Bot check before any database work.
  if (!(await verifyTurnstile(env.TURNSTILE_SECRET, data.turnstileToken))) {
    return errorJson(403, "turnstile_failed");
  }

  // 2. Owner must exist and not be revoked.
  const owner = await env.DB.prepare("SELECT id FROM owners WHERE handle = ? AND revoked = 0")
    .bind(payload.handle)
    .first();
  if (!owner) return errorJson(404, "not_found");

  // 3. Rate limits (HMAC buckets only).
  const nowMs = Date.now();
  if (!(await withinRateLimits(env, request, owner.id, nowMs))) {
    return errorJson(429, "rate_limited");
  }

  // 4. Store ciphertext only, with the UTC day. No sender fields of any kind.
  await env.DB.prepare(
    "INSERT INTO submissions (id, owner_id, ephemeral_pub, iv, ciphertext, day) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(
      crypto.randomUUID(),
      owner.id,
      payload.ephemeral_pub,
      payload.iv,
      payload.ciphertext,
      utcDayString(nowMs),
    )
    .run();

  return json({ ok: true }, 201);
}

function methodNotAllowed(allow) {
  return errorJson(405, "method_not_allowed", { Allow: allow });
}

async function routeApi(request, env, url) {
  if (url.pathname === "/api/submit") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return handleSubmit(request, env);
  }
  const ownerMatch = /^\/api\/owner\/([^/]+)$/.exec(url.pathname);
  if (ownerMatch) {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return handleGetOwner(ownerMatch[1], env);
  }
  return errorJson(404, "not_found");
}

/**
 * Scheduled cleanup (cron "30 21 * * *"): delete submissions older than 30 days
 * (compared by stored UTC day) and expired rate-limit buckets.
 */
export async function runCleanup(env, nowMs = Date.now()) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM submissions WHERE day < ?").bind(retentionCutoffDay(nowMs)),
    env.DB.prepare("DELETE FROM rate_limits WHERE expires_at <= ?").bind(Math.floor(nowMs / 1000)),
  ]);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await routeApi(request, env, url);
      } catch {
        // Never log the error: it could contain bound request data.
        return errorJson(500, "server_error");
      }
    }

    // Non-API requests normally never reach the Worker. Asset misses without a
    // navigation header land here; serve them through the assets binding so the SPA
    // fallback and public/_headers rules still apply.
    if (request.method === "GET" || request.method === "HEAD") {
      return env.ASSETS.fetch(request);
    }
    return new Response("Not found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
      },
    });
  },

  async scheduled(_controller, env) {
    await runCleanup(env);
  },
};
