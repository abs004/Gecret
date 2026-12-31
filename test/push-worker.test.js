import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker, {
  PUSH_NOTIFICATION_PAYLOAD,
  PUSH_NOTIFICATION_TITLE,
  decodeBase64Url,
  encodeBase64Url,
  isAllowedPushEndpoint,
  parsePushSubscriptionPayload,
  parsePushUnsubscribePayload,
} from "../worker/index.js";

const migrations = [
  "0001_init.sql",
  "0002_submission_created_at.sql",
  "0003_push_subscriptions.sql",
].map((file) => readFileSync(new URL(`../migrations/${file}`, import.meta.url), "utf8"));

const textEncoder = new TextEncoder();
const b64 = (bytes) => Buffer.from(bytes).toString("base64");

function createDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const migration of migrations) sqlite.exec(migration);

  const d1 = {
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...values) {
          params = values;
          return statement;
        },
        async first() {
          return sqlite.prepare(sql).get(...params) ?? null;
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...params), success: true, meta: {} };
        },
        run() {
          const result = sqlite.prepare(sql).run(...params);
          return { results: [], success: true, meta: { changes: Number(result.changes) } };
        },
      };
      return statement;
    },
    async batch(statements) {
      const results = [];
      sqlite.exec("BEGIN");
      try {
        for (const statement of statements) results.push(statement.run());
        sqlite.exec("COMMIT");
      } catch (error) {
        try {
          sqlite.exec("ROLLBACK");
        } catch {
          // ignore
        }
        throw error;
      }
      return results;
    },
  };
  return { sqlite, d1 };
}

function createEnv(db, overrides = {}) {
  return {
    DB: db,
    RATE_LIMIT_SECRET: "test-rate-limit-secret",
    TURNSTILE_SECRET: "test-turnstile-secret",
    ...overrides,
  };
}

async function sha256Hex(text) {
  return Buffer.from(await crypto.subtle.digest("SHA-256", textEncoder.encode(text))).toString("hex");
}

async function addOwner(sqlite, { id, handle, loginKey }) {
  sqlite
    .prepare(
      `INSERT INTO owners (id, handle, display_name, blurb, public_key, login_key_hash, created_at, revoked)
       VALUES (?, ?, ?, '', ?, ?, '2026-12-20T00:00:00Z', 0)`,
    )
    .run(
      id,
      handle,
      handle[0].toUpperCase() + handle.slice(1),
      b64([0x04, ...new Uint8Array(64).fill(7)]),
      await sha256Hex(loginKey),
    );
}

async function makeDevice(endpoint) {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const authBytes = crypto.getRandomValues(new Uint8Array(16));
  return {
    endpoint,
    p256dh: encodeBase64Url(publicRaw),
    auth: encodeBase64Url(authBytes),
    publicRaw,
    authBytes,
    privateKey: pair.privateKey,
  };
}

function addSubscription(sqlite, ownerId, device) {
  sqlite
    .prepare(
      `INSERT INTO push_subscriptions (endpoint, owner_id, p256dh, auth)
       VALUES (?, ?, ?, ?)`,
    )
    .run(device.endpoint, ownerId, device.p256dh, device.auth);
}

async function makeVapid() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return {
    secret: JSON.stringify({ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d }),
    publicKey: pair.publicKey,
    publicKeyB64Url: encodeBase64Url(publicRaw),
  };
}

function authHeader(handle, loginKey) {
  return `Gecret ${handle}:${loginKey}`;
}

async function callJson(env, path, options = {}) {
  const {
    method = "POST",
    body,
    handle,
    loginKey,
    ip = "203.0.113.20",
    ctx,
  } = options;
  const headers = { "Content-Type": "application/json" };
  if (handle !== undefined) headers.Authorization = authHeader(handle, loginKey);
  if (ip) headers["cf-connecting-ip"] = ip;
  const response = await worker.fetch(
    new Request(`https://gecret.test${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    ctx,
  );
  let responseBody = null;
  try {
    responseBody = await response.json();
  } catch {
    responseBody = null;
  }
  return { response, body: responseBody };
}

function makeCtx() {
  const waits = [];
  return {
    waits,
    waitUntil(promise) {
      waits.push(Promise.resolve(promise));
    },
    async settle() {
      await Promise.allSettled(waits);
    },
  };
}

function validSubmitBody(handle = "alice") {
  return {
    handle,
    ephemeral_pub: b64([0x04, ...new Uint8Array(64).fill(7)]),
    iv: b64(new Uint8Array(12).fill(3)),
    ciphertext: b64(new Uint8Array(256 + 16).fill(9)),
    turnstileToken: "XXXX.DUMMY.TOKEN.XXXX",
  };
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

async function decryptPushBody(device, body) {
  const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
  const salt = bytes.slice(0, 16);
  const idlen = bytes[20];
  const ephemeralPublic = bytes.slice(21, 21 + idlen);
  const ciphertext = bytes.slice(21 + idlen);
  const serverPublic = await crypto.subtle.importKey(
    "raw",
    ephemeralPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: serverPublic },
      device.privateKey,
      256,
    ),
  );
  const info = new Uint8Array(
    textEncoder.encode("WebPush: info\0").length + device.publicRaw.length + ephemeralPublic.length,
  );
  const prefix = textEncoder.encode("WebPush: info\0");
  info.set(prefix, 0);
  info.set(device.publicRaw, prefix.length);
  info.set(ephemeralPublic, prefix.length + device.publicRaw.length);
  const ikm = await hkdfSha256(shared, device.authBytes, info, 32);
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
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plaintext = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, key, ciphertext),
  );
  assert.equal(plaintext[plaintext.length - 1], 0x02, "last-record delimiter");
  return JSON.parse(new TextDecoder().decode(plaintext.slice(0, -1)));
}

async function verifyVapidHeader(authorization, publicKey) {
  const match = /^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/.exec(authorization);
  assert.ok(match, `unexpected VAPID header: ${authorization}`);
  const [headerPart, payloadPart, signaturePart] = match[1].split(".");
  const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
  const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
  const signature = Buffer.from(signaturePart, "base64url");
  const ok = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    publicKey,
    signature,
    textEncoder.encode(`${headerPart}.${payloadPart}`),
  );
  return { header, payload, ok, k: match[2] };
}

test("push endpoint allowlist accepts only HTTPS known push services", () => {
  for (const endpoint of [
    "https://fcm.googleapis.com/fcm/send/abc123",
    "https://updates.push.services.mozilla.com/wpush/v2/xyz",
    "https://web.push.apple.com/QH123",
    "https://wns2-bl2p.notify.windows.com/w/?token=abc",
  ]) {
    assert.equal(isAllowedPushEndpoint(endpoint), true, endpoint);
  }
  for (const endpoint of [
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://evil.example/push",
    "https://fcm.googleapis.com.evil.example/x",
    "https://user:pass@fcm.googleapis.com/x",
    "https://fcm.googleapis.com:8443/x",
    "https://fcm.googleapis.com/x#frag",
    "https://notify.windows.com/w/",
    `https://fcm.googleapis.com/${"a".repeat(2100)}`,
    "javascript:alert(1)",
    "",
    null,
  ]) {
    assert.equal(isAllowedPushEndpoint(endpoint), false, String(endpoint));
  }
});

test("base64url decoding is strict and rejects padding or invalid characters", () => {
  assert.deepEqual(decodeBase64Url("AQID"), Uint8Array.from([1, 2, 3]));
  assert.deepEqual(decodeBase64Url("AQ-D"), Uint8Array.from([1, 15, 131]));
  assert.equal(decodeBase64Url("AQID="), null);
  assert.equal(decodeBase64Url("AQ+D"), null);
  assert.equal(decodeBase64Url("AQ/D"), null);
  assert.equal(decodeBase64Url("AQJ"), null);
  assert.equal(decodeBase64Url("A"), null);
  assert.equal(decodeBase64Url("!!!!"), null);
});

test("push payload parser validates endpoint, P-256 key point and auth length", async () => {
  const device = await makeDevice("https://fcm.googleapis.com/fcm/send/abc");
  assert.deepEqual(
    await parsePushSubscriptionPayload({
      endpoint: device.endpoint,
      keys: { p256dh: device.p256dh, auth: device.auth },
    }),
    { endpoint: device.endpoint, p256dh: device.p256dh, auth: device.auth },
  );

  const badCases = [
    null,
    [],
    { endpoint: "https://evil.example/x", keys: { p256dh: device.p256dh, auth: device.auth } },
    { endpoint: device.endpoint, keys: null },
    { endpoint: device.endpoint, keys: { p256dh: "bad", auth: device.auth } },
    {
      endpoint: device.endpoint,
      keys: {
        p256dh: encodeBase64Url(new Uint8Array(65).fill(4)),
        auth: device.auth,
      },
    },
    { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: "AAAA" } },
  ];
  for (const value of badCases) {
    assert.equal(await parsePushSubscriptionPayload(value), null);
  }
  assert.deepEqual(parsePushUnsubscribePayload({ endpoint: device.endpoint }), {
    endpoint: device.endpoint,
  });
  assert.equal(parsePushUnsubscribePayload({ endpoint: "http://fcm.googleapis.com/x" }), null);
});

test("subscribe and unsubscribe require owner auth, support multiple devices and isolate owners", async () => {
  const { sqlite, d1 } = createDb();
  const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  await addOwner(sqlite, { id: ALICE, handle: "alice", loginKey: "alice-login-key" });
  await addOwner(sqlite, { id: BOB, handle: "bob", loginKey: "bob-login-key" });
  const env = createEnv(d1);

  const deviceA = await makeDevice("https://fcm.googleapis.com/fcm/send/alice-1");
  const deviceB = await makeDevice("https://updates.push.services.mozilla.com/wpush/v2/alice-2");
  const deviceBob = await makeDevice("https://web.push.apple.com/bob-1");

  const noAuth = await callJson(env, "/api/push/subscribe", {
    body: { endpoint: deviceA.endpoint, keys: { p256dh: deviceA.p256dh, auth: deviceA.auth } },
  });
  assert.equal(noAuth.response.status, 401);

  const wrongKey = await callJson(env, "/api/push/subscribe", {
    handle: "alice",
    loginKey: "wrong",
    body: { endpoint: deviceA.endpoint, keys: { p256dh: deviceA.p256dh, auth: deviceA.auth } },
  });
  assert.equal(wrongKey.response.status, 401);

  const badHost = await callJson(env, "/api/push/subscribe", {
    handle: "alice",
    loginKey: "alice-login-key",
    body: {
      endpoint: "https://evil.example/push",
      keys: { p256dh: deviceA.p256dh, auth: deviceA.auth },
    },
  });
  assert.equal(badHost.response.status, 400);
  assert.deepEqual(badHost.body, { error: "invalid_request" });

  for (const device of [deviceA, deviceB]) {
    const subscribed = await callJson(env, "/api/push/subscribe", {
      handle: "alice",
      loginKey: "alice-login-key",
      body: { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
    });
    assert.equal(subscribed.response.status, 200);
    assert.deepEqual(subscribed.body, { ok: true });
  }
  const subscribedBob = await callJson(env, "/api/push/subscribe", {
    handle: "bob",
    loginKey: "bob-login-key",
    body: { endpoint: deviceBob.endpoint, keys: { p256dh: deviceBob.p256dh, auth: deviceBob.auth } },
  });
  assert.equal(subscribedBob.response.status, 200);

  const columns = sqlite
    .prepare("PRAGMA table_info(push_subscriptions)")
    .all()
    .map((column) => column.name)
    .sort();
  assert.deepEqual(columns, ["auth", "endpoint", "owner_id", "p256dh"]);
  const rows = sqlite
    .prepare("SELECT endpoint, owner_id, p256dh, auth FROM push_subscriptions ORDER BY endpoint")
    .all();
  assert.equal(rows.length, 3);
  assert.deepEqual(Object.keys(rows[0]).sort(), ["auth", "endpoint", "owner_id", "p256dh"]);
  assert.equal(rows.filter((row) => row.owner_id === ALICE).length, 2);

  // Bob cannot remove Alice's subscription.
  const bobUnsubAlice = await callJson(env, "/api/push/unsubscribe", {
    handle: "bob",
    loginKey: "bob-login-key",
    body: { endpoint: deviceA.endpoint },
  });
  assert.equal(bobUnsubAlice.response.status, 200);
  assert.ok(
    sqlite.prepare("SELECT 1 AS found FROM push_subscriptions WHERE endpoint = ?").get(deviceA.endpoint),
  );

  const aliceUnsub = await callJson(env, "/api/push/unsubscribe", {
    handle: "alice",
    loginKey: "alice-login-key",
    body: { endpoint: deviceA.endpoint },
  });
  assert.equal(aliceUnsub.response.status, 200);
  assert.equal(
    sqlite.prepare("SELECT 1 AS found FROM push_subscriptions WHERE endpoint = ?").get(deviceA.endpoint),
    undefined,
  );

  const wrongMethod = await callJson(env, "/api/push/subscribe", { method: "GET" });
  assert.equal(wrongMethod.response.status, 405);
  assert.equal(wrongMethod.response.headers.get("Allow"), "POST");
});

test("key reset deletes only that owner's push subscriptions", async () => {
  const { sqlite, d1 } = createDb();
  const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  await addOwner(sqlite, { id: ALICE, handle: "alice", loginKey: "alice-login-key" });
  await addOwner(sqlite, { id: BOB, handle: "bob", loginKey: "bob-login-key" });
  const env = createEnv(d1);
  addSubscription(sqlite, ALICE, await makeDevice("https://fcm.googleapis.com/fcm/send/alice-a"));
  addSubscription(sqlite, ALICE, await makeDevice("https://fcm.googleapis.com/fcm/send/alice-b"));
  addSubscription(sqlite, BOB, await makeDevice("https://fcm.googleapis.com/fcm/send/bob-a"));

  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const newPublicKey = b64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const newHash = await sha256Hex("new-alice-key");
  const reset = await callJson(env, "/api/inbox/reset", {
    handle: "alice",
    loginKey: "alice-login-key",
    body: { public_key: newPublicKey, login_key_hash: newHash },
  });
  assert.equal(reset.response.status, 200);
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE owner_id = ?").get(ALICE).n,
    0,
  );
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE owner_id = ?").get(BOB).n,
    1,
  );
});

test("submit stores the message then sends one push per device with only the fixed title", async () => {
  const { sqlite, d1 } = createDb();
  const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  await addOwner(sqlite, { id: ALICE, handle: "alice", loginKey: "alice-login-key" });
  await addOwner(sqlite, { id: BOB, handle: "bob", loginKey: "bob-login-key" });
  const vapid = await makeVapid();
  const env = createEnv(d1, { VAPID_PRIVATE_KEY: vapid.secret });

  const deviceA = await makeDevice("https://fcm.googleapis.com/fcm/send/alice-1");
  const deviceB = await makeDevice("https://updates.push.services.mozilla.com/wpush/v2/alice-2");
  const deviceBob = await makeDevice("https://web.push.apple.com/bob-1");
  addSubscription(sqlite, ALICE, deviceA);
  addSubscription(sqlite, ALICE, deviceB);
  addSubscription(sqlite, BOB, deviceBob);

  const originalFetch = globalThis.fetch;
  const pushCalls = [];
  let submissionCountAtPush = null;
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith("https://challenges.cloudflare.com/")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      submissionCountAtPush ??= sqlite.prepare("SELECT COUNT(*) AS n FROM submissions").get().n;
      pushCalls.push({ url: String(url), init });
      return new Response(null, { status: 201 });
    };

    const ctx1 = makeCtx();
    const first = await callJson(env, "/api/submit", {
      body: validSubmitBody("alice"),
      ctx: ctx1,
    });
    assert.equal(first.response.status, 201);
    assert.deepEqual(first.body, { ok: true });
    assert.equal(ctx1.waits.length, 1, "push work is handed to ctx.waitUntil");
    await ctx1.settle();

    assert.equal(submissionCountAtPush, 1, "push is sent only after the message row exists");
    assert.equal(pushCalls.length, 2, "one notification per alice device, none for bob");
    assert.ok(!pushCalls.some((call) => call.url === deviceBob.endpoint));

    const byEndpoint = new Map(pushCalls.map((call) => [call.url, call]));
    for (const [device, endpoint] of [
      [deviceA, deviceA.endpoint],
      [deviceB, deviceB.endpoint],
    ]) {
      const call = byEndpoint.get(endpoint);
      assert.ok(call, `called ${endpoint}`);
      assert.equal(call.init.method, "POST");
      assert.equal(call.init.headers["Content-Encoding"], "aes128gcm");
      assert.equal(call.init.headers["Content-Type"], "application/octet-stream");
      assert.equal(call.init.headers.TTL, "86400");
      const vapidInfo = await verifyVapidHeader(call.init.headers.Authorization, vapid.publicKey);
      assert.equal(vapidInfo.header.alg, "ES256");
      assert.equal(vapidInfo.header.typ, "JWT");
      assert.equal(vapidInfo.ok, true, "VAPID JWT signature verifies");
      assert.equal(vapidInfo.k, vapid.publicKeyB64Url);
      assert.equal(vapidInfo.payload.aud, new URL(endpoint).origin);
      assert.equal(vapidInfo.payload.sub, "https://gecret.gecapps.workers.dev");
      assert.ok(vapidInfo.payload.exp > Math.floor(Date.now() / 1000));

      const payload = await decryptPushBody(device, call.init.body);
      assert.deepEqual(payload, { title: "New anonymous message" });
      assert.deepEqual(Object.keys(payload), ["title"]);
      assert.equal(PUSH_NOTIFICATION_TITLE, "New anonymous message");
      assert.equal(PUSH_NOTIFICATION_PAYLOAD, '{"title":"New anonymous message"}');
    }

    // Every new message notifies again (no throttling or batching).
    pushCalls.length = 0;
    const ctx2 = makeCtx();
    const second = await callJson(env, "/api/submit", {
      body: validSubmitBody("alice"),
      ctx: ctx2,
    });
    assert.equal(second.response.status, 201);
    await ctx2.settle();
    assert.equal(pushCalls.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("push failures do not fail or delay submission, and 404/410 subscriptions are deleted", async () => {
  const { sqlite, d1 } = createDb();
  const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  await addOwner(sqlite, { id: ALICE, handle: "alice", loginKey: "alice-login-key" });
  const vapid = await makeVapid();
  const env = createEnv(d1, { VAPID_PRIVATE_KEY: vapid.secret });

  const gone = await makeDevice("https://fcm.googleapis.com/fcm/send/gone");
  const gone410 = await makeDevice("https://fcm.googleapis.com/fcm/send/gone-410");
  const alive = await makeDevice("https://fcm.googleapis.com/fcm/send/alive");
  const failing = await makeDevice("https://fcm.googleapis.com/fcm/send/failing");
  for (const device of [gone, gone410, alive, failing]) addSubscription(sqlite, ALICE, device);

  const originalFetch = globalThis.fetch;
  try {
    let releaseSlowPush;
    const slowPush = new Promise((resolve) => {
      releaseSlowPush = resolve;
    });
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.startsWith("https://challenges.cloudflare.com/")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (target === gone.endpoint) return new Response(null, { status: 404 });
      if (target === gone410.endpoint) return new Response(null, { status: 410 });
      if (target === failing.endpoint) throw new TypeError("push service down");
      if (target === alive.endpoint) {
        await slowPush;
        return new Response(null, { status: 201 });
      }
      return new Response(null, { status: 500 });
    };

    const ctx = makeCtx();
    const response = await Promise.race([
      worker.fetch(
        new Request("https://gecret.test/api/submit", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "cf-connecting-ip": "203.0.113.30",
          },
          body: JSON.stringify(validSubmitBody("alice")),
        }),
        env,
        ctx,
      ),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("submit waited for push")), 1000),
      ),
    ]);
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(ctx.waits.length, 1);

    // The slow push is still pending; releasing it lets waitUntil finish.
    releaseSlowPush();
    await ctx.settle();

    const remaining = sqlite
      .prepare("SELECT endpoint FROM push_subscriptions ORDER BY endpoint")
      .all()
      .map((row) => row.endpoint);
    assert.deepEqual(remaining, [alive.endpoint, failing.endpoint].sort());
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("missing VAPID secret skips push without affecting submission", async () => {
  const { sqlite, d1 } = createDb();
  const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  await addOwner(sqlite, { id: ALICE, handle: "alice", loginKey: "alice-login-key" });
  const env = createEnv(d1);
  addSubscription(sqlite, ALICE, await makeDevice("https://fcm.googleapis.com/fcm/send/alice"));

  const originalFetch = globalThis.fetch;
  let pushFetches = 0;
  try {
    globalThis.fetch = async (url) => {
      if (String(url).startsWith("https://challenges.cloudflare.com/")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      pushFetches += 1;
      return new Response(null, { status: 201 });
    };
    const ctx = makeCtx();
    const result = await callJson(env, "/api/submit", {
      body: validSubmitBody("alice"),
      ctx,
    });
    assert.equal(result.response.status, 201);
    await ctx.settle();
    assert.equal(pushFetches, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
