/**
 * Gecret Worker — sending, owner setup/recovery/inbox API, Web Push + scheduled cleanup.
 *
 * Privacy rules enforced here:
 * - Nothing is ever logged (no console.* calls, no request/bodies/IPs/tokens).
 * - No cookies, sessions or user agents are read or stored. The Authorization header
 *   is read only on /api/inbox and /api/push routes to verify the owner login key
 *   (hashed with SHA-256 and compared in constant time); it is never logged or stored.
 * - /api/setup accepts only an invite code, profile fields, the public key and the
 *   login-key hash; private keys and recovery codes never reach the server.
 * - Invites store only a SHA-256 hash of the single-use code.
 * - /api/submit stores ciphertext, a UTC day (YYYY-MM-DD), a server-set created_at
 *   timestamp and nothing about the sender. The timestamp is visible only in the
 *   owner's inbox; legacy rows without one keep created_at = NULL.
 * - /api/push/subscribe stores only the owning owner id, the HTTPS push service
 *   endpoint and the browser-generated push encryption keys (p256dh, auth). Push
 *   notifications contain only the fixed title "New anonymous message": no message
 *   text, sender data or sending time. Push failures never affect submissions.
 * - Client IPs are read from CF-Connecting-IP for one purpose only: as inputs to
 *   HMAC-SHA256(RATE_LIMIT_SECRET, ...) which produce opaque bucket keys. The raw IP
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
const INVITE_CODE_RE = /^[A-Za-z0-9_-]{32,128}$/;
const LOGIN_KEY_HASH_RE = /^[0-9a-f]{64}$/;
const INVITE_TTL_DAYS = 7;
const SUBMISSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Accepts both the current ISO timestamp cursor and the legacy day-only cursor so
// an inbox that was already paginating keeps working across the migration.
const INBOX_CURSOR_RE =
  /^(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}\.\d{3}Z)?):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
// Sort key for submissions: exact server timestamp when present, otherwise UTC
// midnight of the legacy day so old rows order consistently with new rows.
const SUBMISSION_SORT_KEY_SQL = "COALESCE(created_at, day || 'T00:00:00.000Z')";
const LEGACY_SORT_KEY_SUFFIX = "T00:00:00.000Z";
const INBOX_DEFAULT_LIMIT = 20;
const INBOX_MAX_LIMIT = 50;
const DUMMY_LOGIN_KEY_HASH = "0".repeat(64);
const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
// Rate limits — single source of truth (documented in README "API" section).
export const RATE_LIMITS = Object.freeze({
  perSenderPerDay: 30, // per (sender IP, owner) HMAC bucket, per UTC day
  perOwnerPerHour: 200, // per owner across all senders, per UTC hour
  failedLoginsPerHour: 10, // per IP HMAC bucket, per UTC hour
});
const RETENTION_DAYS = 30;
const DAY_MS = 86_400_000;
const textEncoder = new TextEncoder();

// Web Push (RFC 8030/8291/8292) constants. Standard VAPID + aes128gcm only.
export const PUSH_NOTIFICATION_TITLE = "New anonymous message";
// Deliberately only the fixed title: no message text, sender data or timestamp.
export const PUSH_NOTIFICATION_PAYLOAD = JSON.stringify({ title: PUSH_NOTIFICATION_TITLE });
export const PUSH_ENDPOINT_MAX_LENGTH = 2048;
const PUSH_P256DH_BYTES = 65;
const PUSH_AUTH_BYTES = 16;
const PUSH_RECORD_SIZE = 4096;
const PUSH_TTL_SECONDS = 86_400;
const VAPID_SUBJECT = "https://gecret.gecapps.workers.dev";
const VAPID_JWT_TTL_SECONDS = 12 * 60 * 60;
// Known browser push services (HTTPS only). Unknown hosts are rejected.
const PUSH_SERVICE_HOSTS = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
]);
const WINDOWS_PUSH_HOST_SUFFIX = ".notify.windows.com";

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

// Strict base64url (unpadded): URL-safe alphabet, canonical trailing bits, no padding.
export function decodeBase64Url(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  if (value.length % 4 === 1) return null;
  const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
  const standard = padded.replaceAll("-", "+").replaceAll("_", "/");
  return decodeBase64(standard);
}

export function encodeBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/**
 * Accept only HTTPS push endpoints hosted by known browser push services. Rejects
 * credentials, non-default ports, fragments, unknown hosts and overlong URLs.
 */
export function isAllowedPushEndpoint(endpoint) {
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > PUSH_ENDPOINT_MAX_LENGTH) {
    return false;
  }
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port) return false;
  if (url.hash) return false;
  const host = url.hostname.toLowerCase();
  if (PUSH_SERVICE_HOSTS.has(host)) return true;
  return host.length > WINDOWS_PUSH_HOST_SUFFIX.length && host.endsWith(WINDOWS_PUSH_HOST_SUFFIX);
}

/**
 * Validate an authenticated subscribe body: only endpoint + browser push keys.
 */
export async function parsePushSubscriptionPayload(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { endpoint, keys } = data;
  if (!isAllowedPushEndpoint(endpoint)) return null;
  if (!keys || typeof keys !== "object" || Array.isArray(keys)) return null;
  const { p256dh, auth } = keys;
  const p256dhBytes = decodeBase64Url(p256dh);
  if (!p256dhBytes || p256dhBytes.length !== PUSH_P256DH_BYTES || p256dhBytes[0] !== 0x04) return null;
  const authBytes = decodeBase64Url(auth);
  if (!authBytes || authBytes.length !== PUSH_AUTH_BYTES) return null;
  try {
    await crypto.subtle.importKey(
      "raw",
      p256dhBytes,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
  } catch {
    return null;
  }
  return { endpoint, p256dh, auth };
}

export function parsePushUnsubscribePayload(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { endpoint } = data;
  if (!isAllowedPushEndpoint(endpoint)) return null;
  return { endpoint };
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

// Do not just check the length/prefix: make sure WebCrypto accepts it as a P-256 point.
async function isValidOwnerPublicKey(value) {
  const bytes = decodeBase64(value);
  if (!bytes || bytes.length !== EPHEMERAL_PUB_BYTES || bytes[0] !== 0x04) return false;
  try {
    await crypto.subtle.importKey(
      "raw",
      bytes,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Validate a setup body. Only the public key and login-key hash are accepted: the
 * private key and recovery code never leave the owner's browser.
 */
export async function parseSetupPayload(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { invite_code, handle, display_name, blurb = "", public_key, login_key_hash } = data;
  if (typeof invite_code !== "string" || !INVITE_CODE_RE.test(invite_code)) return null;
  if (typeof handle !== "string" || !HANDLE_RE.test(handle)) return null;
  if (typeof display_name !== "string" || typeof blurb !== "string") return null;
  if (typeof public_key !== "string") return null;
  if (typeof login_key_hash !== "string" || !LOGIN_KEY_HASH_RE.test(login_key_hash)) return null;

  const displayName = display_name.trim();
  const cleanBlurb = blurb.trim();
  if (!displayName || displayName.length > 60) return null;
  if (cleanBlurb.length > 200) return null;
  if (/[\u0000-\u001f\u007f]/.test(displayName + cleanBlurb)) return null;
  if (!(await isValidOwnerPublicKey(public_key))) return null;

  return {
    invite_code,
    handle,
    display_name: displayName,
    blurb: cleanBlurb,
    public_key,
    login_key_hash,
  };
}

export async function parseResetPayload(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const { public_key, login_key_hash } = data;
  if (typeof public_key !== "string") return null;
  if (typeof login_key_hash !== "string" || !LOGIN_KEY_HASH_RE.test(login_key_hash)) return null;
  if (!(await isValidOwnerPublicKey(public_key))) return null;
  return { public_key, login_key_hash };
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

export function inviteCutoffIso(nowMs) {
  return `${new Date(nowMs - INVITE_TTL_DAYS * DAY_MS).toISOString().slice(0, 19)}Z`;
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

async function hkdfSha256(ikm, salt, info, length) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

// VAPID_PRIVATE_KEY is a P-256 JWK JSON string (see scripts/generate-vapid-keys.mjs).
// The public key is derived from its x/y coordinates, avoiding a second secret.
async function loadVapid(env) {
  const raw = env?.VAPID_PRIVATE_KEY;
  if (typeof raw !== "string" || raw.length === 0) return null;
  let jwk;
  try {
    jwk = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256") return null;
  if (typeof jwk.x !== "string" || typeof jwk.y !== "string" || typeof jwk.d !== "string") {
    return null;
  }
  const x = decodeBase64Url(jwk.x);
  const y = decodeBase64Url(jwk.y);
  if (!x || !y || x.length !== 32 || y.length !== 32) return null;
  const publicBytes = new Uint8Array(65);
  publicBytes[0] = 0x04;
  publicBytes.set(x, 1);
  publicBytes.set(y, 33);
  let privateKey;
  try {
    privateKey = await crypto.subtle.importKey(
      "jwk",
      { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"],
    );
  } catch {
    return null;
  }
  return { privateKey, publicKey: encodeBase64Url(publicBytes) };
}

async function buildVapidAuthorization(endpoint, vapid, nowMs) {
  const audience = new URL(endpoint).origin;
  const header = encodeBase64Url(
    textEncoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })),
  );
  const payload = encodeBase64Url(
    textEncoder.encode(
      JSON.stringify({
        aud: audience,
        exp: Math.floor(nowMs / 1000) + VAPID_JWT_TTL_SECONDS,
        sub: VAPID_SUBJECT,
      }),
    ),
  );
  const signingInput = `${header}.${payload}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    vapid.privateKey,
    textEncoder.encode(signingInput),
  );
  const token = `${signingInput}.${encodeBase64Url(new Uint8Array(signature))}`;
  return `vapid t=${token}, k=${vapid.publicKey}`;
}

// RFC 8291 aes128gcm content encoding for a single push message record.
async function encryptPushPayload(subscription, payloadBytes) {
  const clientPublic = decodeBase64Url(subscription.p256dh);
  const authSecret = decodeBase64Url(subscription.auth);
  if (!clientPublic || clientPublic.length !== PUSH_P256DH_BYTES || clientPublic[0] !== 0x04) {
    throw new Error("bad subscription key");
  }
  if (!authSecret || authSecret.length !== PUSH_AUTH_BYTES) throw new Error("bad auth secret");

  const clientKey = await crypto.subtle.importKey(
    "raw",
    clientPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ephemeral = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const ephemeralPublic = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: clientKey },
      ephemeral.privateKey,
      256,
    ),
  );

  const keyInfo = new Uint8Array(
    textEncoder.encode("WebPush: info\0").length + clientPublic.length + ephemeralPublic.length,
  );
  let offset = 0;
  const infoPrefix = textEncoder.encode("WebPush: info\0");
  keyInfo.set(infoPrefix, offset);
  offset += infoPrefix.length;
  keyInfo.set(clientPublic, offset);
  offset += clientPublic.length;
  keyInfo.set(ephemeralPublic, offset);

  const ikm = await hkdfSha256(shared, authSecret, keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdfSha256(
    ikm,
    salt,
    textEncoder.encode("Content-Encoding: aes128gcm\0"),
    16,
  );
  const nonce = await hkdfSha256(
    ikm,
    salt,
    textEncoder.encode("Content-Encoding: nonce\0"),
    12,
  );
  const contentKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const plaintext = new Uint8Array(payloadBytes.length + 1);
  plaintext.set(payloadBytes, 0);
  plaintext[payloadBytes.length] = 0x02; // last-record delimiter
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, tagLength: 128 },
      contentKey,
      plaintext,
    ),
  );

  // aes128gcm header: salt(16) || rs(4, big-endian) || idlen(1) || keyid(65) || ciphertext.
  const body = new Uint8Array(16 + 4 + 1 + ephemeralPublic.length + ciphertext.length);
  body.set(salt, 0);
  new DataView(body.buffer).setUint32(16, PUSH_RECORD_SIZE, false);
  body[20] = ephemeralPublic.length;
  body.set(ephemeralPublic, 21);
  body.set(ciphertext, 21 + ephemeralPublic.length);
  return body;
}

async function sendWebPush(subscription, payloadBytes, vapid, nowMs) {
  if (!isAllowedPushEndpoint(subscription.endpoint)) return { remove: false, status: 0 };
  const authorization = await buildVapidAuthorization(subscription.endpoint, vapid, nowMs);
  const body = await encryptPushPayload(subscription, payloadBytes);
  const response = await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      Authorization: authorization,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(PUSH_TTL_SECONDS),
    },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  return { remove: response.status === 404 || response.status === 410, status: response.status };
}

/**
 * Notify every subscribed device of one owner. Called from ctx.waitUntil after the
 * message is stored. Never throws, never logs, and removes subscriptions on 404/410.
 */
export async function notifyOwner(env, ownerId, nowMs = Date.now()) {
  try {
    const vapid = await loadVapid(env);
    if (!vapid) return;
    const result = await env.DB.prepare(
      "SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE owner_id = ?",
    )
      .bind(ownerId)
      .all();
    const subscriptions = Array.isArray(result?.results) ? result.results : [];
    if (subscriptions.length === 0) return;

    const payloadBytes = textEncoder.encode(PUSH_NOTIFICATION_PAYLOAD);
    const expired = [];
    await Promise.all(
      subscriptions.map(async (subscription) => {
        try {
          const outcome = await sendWebPush(subscription, payloadBytes, vapid, nowMs);
          if (outcome.remove) expired.push(subscription.endpoint);
        } catch {
          // Push failures are isolated per device and never logged.
        }
      }),
    );
    if (expired.length > 0) {
      try {
        await env.DB.batch(
          expired.map((endpoint) =>
            env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(endpoint),
          ),
        );
      } catch {
        // Best effort cleanup; a later send or reset will remove stale rows.
      }
    }
  } catch {
    // Never let a background push failure surface or get logged.
  }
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

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Constant-time comparison for two 64-character lowercase SHA-256 hex strings.
export function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== 64 || b.length !== 64) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// "Authorization: Gecret <handle>:<loginKey>" — credentials are never accepted in the URL.
export function parseAuthHeader(value) {
  if (typeof value !== "string") return null;
  const match = /^Gecret ([a-z0-9_]{3,20}):([A-Za-z0-9_-]{1,256})$/i.exec(value.trim());
  if (!match) return null;
  if (match[1] !== match[1].toLowerCase()) return null;
  return { handle: match[1], loginKey: match[2] };
}

// Opaque failed-login bucket for the caller's IP and current UTC hour. The raw IP is
// only ever an HMAC input here; it is never stored, logged or returned.
async function loginLimitContext(env, request, nowMs) {
  const nowSec = Math.floor(nowMs / 1000);
  const hour = new Date(nowMs).toISOString().slice(0, 13); // YYYY-MM-DDTHH (UTC)
  const hourExpires = Math.floor(nowSec / 3600) * 3600 + 3600;
  const ip = (request.headers.get("cf-connecting-ip") || "").trim() || "unknown";
  const bucket = await hmacHex(env.RATE_LIMIT_SECRET, `login-fail:v1\n${ip}\n${hour}`);
  const row = await env.DB.prepare("SELECT count, expires_at FROM rate_limits WHERE bucket = ?")
    .bind(bucket)
    .first();
  const blocked = Boolean(
    row && row.expires_at > nowSec && row.count >= RATE_LIMITS.failedLoginsPerHour,
  );
  return { bucket, hourExpires, nowSec, blocked, retryAfter: Math.max(1, hourExpires - nowSec) };
}

/**
 * Verify the owner login key from the Authorization header.
 * Returns { status: "ok", owner } or one of { status: "unauthorized" | "rate_limited" | "server_error" }.
 * Unknown handles, wrong keys and revoked owners all produce the same 401.
 */
async function authenticateOwner(request, env) {
  if (!env.RATE_LIMIT_SECRET) return { status: "server_error" };
  const nowMs = Date.now();
  const limit = await loginLimitContext(env, request, nowMs);
  if (limit.blocked) return { status: "rate_limited", retryAfter: limit.retryAfter };

  const header = request.headers.get("authorization");
  const parsed = parseAuthHeader(header);
  let owner = null;
  let keyHash = "";
  if (parsed) {
    keyHash = await sha256Hex(parsed.loginKey);
    owner = await env.DB.prepare(
      "SELECT id, login_key_hash FROM owners WHERE handle = ? AND revoked = 0",
    )
      .bind(parsed.handle)
      .first();
  }

  // Always compare against a 64-char hash so missing handles and wrong keys take the
  // same comparison path.
  const storedHash = owner ? owner.login_key_hash : DUMMY_LOGIN_KEY_HASH;
  const keyOk = parsed !== null && timingSafeEqualHex(keyHash, storedHash);
  if (!parsed || !owner || !keyOk) {
    // Rate-limit failed login attempts only (a request with no auth header is just 401).
    if (header !== null) {
      await bumpBucket(
        env.DB,
        limit.bucket,
        RATE_LIMITS.failedLoginsPerHour,
        limit.hourExpires,
        limit.nowSec,
      );
    }
    return { status: "unauthorized" };
  }
  return { status: "ok", owner };
}

function authErrorResponse(auth) {
  if (auth.status === "server_error") return errorJson(500, "server_error");
  if (auth.status === "rate_limited") {
    return errorJson(429, "rate_limited", { "Retry-After": String(auth.retryAfter) });
  }
  return errorJson(401, "unauthorized");
}

async function handleGetInbox(request, env, url) {
  const auth = await authenticateOwner(request, env);
  if (auth.status !== "ok") return authErrorResponse(auth);

  let limit = INBOX_DEFAULT_LIMIT;
  const rawLimit = url.searchParams.get("limit");
  if (rawLimit !== null) {
    if (!/^\d{1,2}$/.test(rawLimit)) return errorJson(400, "invalid_request");
    limit = Number(rawLimit);
    if (limit < 1 || limit > INBOX_MAX_LIMIT) return errorJson(400, "invalid_request");
  }

  let cursor = null;
  const rawCursor = url.searchParams.get("cursor");
  if (rawCursor !== null) {
    const match = INBOX_CURSOR_RE.exec(rawCursor);
    if (!match) return errorJson(400, "invalid_request");
    const sortKey = match[1].length === 10 ? `${match[1]}${LEGACY_SORT_KEY_SUFFIX}` : match[1];
    if (!Number.isFinite(Date.parse(sortKey))) return errorJson(400, "invalid_request");
    cursor = { sortKey, id: match[2] };
  }

  const statement = cursor
    ? env.DB.prepare(
        `SELECT id, ephemeral_pub, iv, ciphertext, day, created_at,
                ${SUBMISSION_SORT_KEY_SQL} AS sort_key
         FROM submissions
         WHERE owner_id = ?
           AND (${SUBMISSION_SORT_KEY_SQL} < ? OR (${SUBMISSION_SORT_KEY_SQL} = ? AND id < ?))
         ORDER BY ${SUBMISSION_SORT_KEY_SQL} DESC, id DESC LIMIT ?`,
      ).bind(auth.owner.id, cursor.sortKey, cursor.sortKey, cursor.id, limit + 1)
    : env.DB.prepare(
        `SELECT id, ephemeral_pub, iv, ciphertext, day, created_at,
                ${SUBMISSION_SORT_KEY_SQL} AS sort_key
         FROM submissions
         WHERE owner_id = ?
         ORDER BY ${SUBMISSION_SORT_KEY_SQL} DESC, id DESC LIMIT ?`,
      ).bind(auth.owner.id, limit + 1);
  const result = await statement.all();
  const rows = Array.isArray(result?.results) ? result.results : [];
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = rows.length > limit && last ? `${last.sort_key}:${last.id}` : null;

  return json({
    messages: page.map((row) => ({
      id: row.id,
      ephemeral_pub: row.ephemeral_pub,
      iv: row.iv,
      ciphertext: row.ciphertext,
      day: row.day,
      created_at: row.created_at ?? null,
    })),
    next_cursor: nextCursor,
  });
}

async function handleDeleteInboxItem(request, env, rawId) {
  const auth = await authenticateOwner(request, env);
  if (auth.status !== "ok") return authErrorResponse(auth);

  let id;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    return errorJson(404, "not_found");
  }
  if (!SUBMISSION_ID_RE.test(id)) return errorJson(404, "not_found");

  // Owner id is part of the DELETE predicate: an owner can never delete another owner's row.
  const result = await env.DB.prepare("DELETE FROM submissions WHERE id = ? AND owner_id = ?")
    .bind(id, auth.owner.id)
    .run();
  if (!result || !result.meta || !(result.meta.changes > 0)) return errorJson(404, "not_found");
  return json({ ok: true });
}

async function handlePushSubscribe(request, env) {
  const auth = await authenticateOwner(request, env);
  if (auth.status !== "ok") return authErrorResponse(auth);

  const { data, error } = await readJsonObject(request);
  if (error) return error;
  const payload = await parsePushSubscriptionPayload(data);
  if (!payload) return errorJson(400, "invalid_request");

  await env.DB.prepare(
    `INSERT INTO push_subscriptions (endpoint, owner_id, p256dh, auth)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       owner_id = excluded.owner_id,
       p256dh = excluded.p256dh,
       auth = excluded.auth`,
  )
    .bind(payload.endpoint, auth.owner.id, payload.p256dh, payload.auth)
    .run();
  return json({ ok: true });
}

async function handlePushUnsubscribe(request, env) {
  const auth = await authenticateOwner(request, env);
  if (auth.status !== "ok") return authErrorResponse(auth);

  const { data, error } = await readJsonObject(request);
  if (error) return error;
  const payload = parsePushUnsubscribePayload(data);
  if (!payload) return errorJson(400, "invalid_request");

  await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND owner_id = ?")
    .bind(payload.endpoint, auth.owner.id)
    .run();
  return json({ ok: true });
}

async function readJsonObject(request) {
  const body = await readBodyLimited(request, MAX_BODY_BYTES);
  if (body === TOO_LARGE) return { error: errorJson(413, "payload_too_large") };
  if (!body) return { error: errorJson(400, "invalid_request") };
  try {
    return { data: JSON.parse(new TextDecoder().decode(body)) };
  } catch {
    return { error: errorJson(400, "invalid_request") };
  }
}

async function handleSetup(request, env) {
  const { data, error } = await readJsonObject(request);
  if (error) return error;
  const payload = await parseSetupPayload(data);
  if (!payload) return errorJson(400, "invalid_request");

  const nowMs = Date.now();
  const nowIso = `${new Date(nowMs).toISOString().slice(0, 19)}Z`;
  const cutoff = inviteCutoffIso(nowMs);
  const codeHash = await sha256Hex(payload.invite_code);

  // Friendly pre-checks. The batch below is the authoritative, atomic check.
  const invite = await env.DB.prepare(
    "SELECT code_hash FROM invites WHERE code_hash = ? AND used_at IS NULL AND created_at >= ?",
  )
    .bind(codeHash, cutoff)
    .first();
  if (!invite) return errorJson(410, "invite_invalid");

  const existingHandle = await env.DB.prepare("SELECT 1 AS found FROM owners WHERE handle = ?")
    .bind(payload.handle)
    .first();
  if (existingHandle) return errorJson(409, "handle_taken");

  const ownerId = crypto.randomUUID();
  // One D1 batch is a single transaction:
  // - The owner row is inserted only while the invite is still unused and unexpired.
  // - The invite is consumed only if this exact owner row now exists. A taken handle
  //   (ON CONFLICT DO NOTHING) leaves the invite unused so another handle can be tried.
  // - Concurrent requests serialize on the database, so only one can consume the invite.
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO owners (id, handle, display_name, blurb, public_key, login_key_hash, created_at, revoked)
       SELECT ?, ?, ?, ?, ?, ?, ?, 0
       FROM invites
       WHERE code_hash = ? AND used_at IS NULL AND created_at >= ?
       ON CONFLICT(handle) DO NOTHING`,
    ).bind(
      ownerId,
      payload.handle,
      payload.display_name,
      payload.blurb,
      payload.public_key,
      payload.login_key_hash,
      nowIso,
      codeHash,
      cutoff,
    ),
    env.DB.prepare(
      `UPDATE invites SET used_at = ?
       WHERE code_hash = ? AND used_at IS NULL AND created_at >= ?
         AND EXISTS (
           SELECT 1 FROM owners
           WHERE id = ? AND handle = ? AND public_key = ? AND login_key_hash = ?
         )`,
    ).bind(
      nowIso,
      codeHash,
      cutoff,
      ownerId,
      payload.handle,
      payload.public_key,
      payload.login_key_hash,
    ),
  ]);

  const inserted = Number(results?.[0]?.meta?.changes) > 0;
  const consumed = Number(results?.[1]?.meta?.changes) > 0;
  if (inserted && consumed) return json({ ok: true }, 201);

  if (!inserted) {
    const handleRow = await env.DB.prepare("SELECT 1 AS found FROM owners WHERE handle = ?")
      .bind(payload.handle)
      .first();
    if (handleRow) return errorJson(409, "handle_taken");
    return errorJson(410, "invite_invalid");
  }
  // Inserted but not consumed should be impossible inside one batch transaction.
  return errorJson(500, "server_error");
}

async function handleResetInboxKeys(request, env) {
  const auth = await authenticateOwner(request, env);
  if (auth.status !== "ok") return authErrorResponse(auth);

  const { data, error } = await readJsonObject(request);
  if (error) return error;
  const payload = await parseResetPayload(data);
  if (!payload) return errorJson(400, "invalid_request");

  // Atomic: replace the owner's credentials, delete every message encrypted to
  // the old public key and remove all push subscriptions for that owner. Old login
  // keys and recovery codes stop working immediately.
  const results = await env.DB.batch([
    env.DB.prepare(
      "UPDATE owners SET public_key = ?, login_key_hash = ? WHERE id = ? AND revoked = 0",
    ).bind(payload.public_key, payload.login_key_hash, auth.owner.id),
    env.DB.prepare("DELETE FROM submissions WHERE owner_id = ?").bind(auth.owner.id),
    env.DB.prepare("DELETE FROM push_subscriptions WHERE owner_id = ?").bind(auth.owner.id),
  ]);

  if (!(Number(results?.[0]?.meta?.changes) > 0)) return errorJson(401, "unauthorized");
  return json({ ok: true });
}

async function handleSubmit(request, env, ctx) {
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

  // 4. Store ciphertext, the UTC day and the server's exact send time. No sender
  // fields of any kind; created_at is never taken from the request body.
  await env.DB.prepare(
    `INSERT INTO submissions (id, owner_id, ephemeral_pub, iv, ciphertext, day, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      owner.id,
      payload.ephemeral_pub,
      payload.iv,
      payload.ciphertext,
      utcDayString(nowMs),
      new Date(nowMs).toISOString(),
    )
    .run();

  // 5. Notify every subscribed device after storing, in the background. A push
  // failure must never fail or delay the 201 response.
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(notifyOwner(env, owner.id, nowMs));
  }

  return json({ ok: true }, 201);
}

function methodNotAllowed(allow) {
  return errorJson(405, "method_not_allowed", { Allow: allow });
}

async function routeApi(request, env, url, ctx) {
  if (url.pathname === "/api/submit") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return handleSubmit(request, env, ctx);
  }
  if (url.pathname === "/api/setup") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return handleSetup(request, env);
  }
  if (url.pathname === "/api/inbox") {
    if (request.method !== "GET") return methodNotAllowed("GET");
    return handleGetInbox(request, env, url);
  }
  if (url.pathname === "/api/inbox/reset") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return handleResetInboxKeys(request, env);
  }
  if (url.pathname === "/api/push/subscribe") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return handlePushSubscribe(request, env);
  }
  if (url.pathname === "/api/push/unsubscribe") {
    if (request.method !== "POST") return methodNotAllowed("POST");
    return handlePushUnsubscribe(request, env);
  }
  const inboxItemMatch = /^\/api\/inbox\/([^/]+)$/.exec(url.pathname);
  if (inboxItemMatch) {
    if (request.method !== "DELETE") return methodNotAllowed("DELETE");
    return handleDeleteInboxItem(request, env, inboxItemMatch[1]);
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
 * (compared by stored UTC day), expired rate-limit buckets and unused invites
 * older than 7 days.
 */
export async function runCleanup(env, nowMs = Date.now()) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM submissions WHERE day < ?").bind(retentionCutoffDay(nowMs)),
    env.DB.prepare("DELETE FROM rate_limits WHERE expires_at <= ?").bind(Math.floor(nowMs / 1000)),
    env.DB.prepare("DELETE FROM invites WHERE used_at IS NULL AND created_at < ?").bind(
      inviteCutoffIso(nowMs),
    ),
    env.DB.prepare(
      "DELETE FROM push_subscriptions WHERE owner_id NOT IN (SELECT id FROM owners)",
    ),
  ]);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await routeApi(request, env, url, ctx);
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
