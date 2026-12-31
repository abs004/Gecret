import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker, {
  RATE_LIMITS,
  inviteCutoffIso,
  parseAuthHeader,
  parseResetPayload,
  parseSetupPayload,
  runCleanup,
  timingSafeEqualHex,
  utcDayString,
} from "../worker/index.js";

const schema = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const schemaCreatedAt = readFileSync(
  new URL("../migrations/0002_submission_created_at.sql", import.meta.url),
  "utf8",
);
const schemaPushSubscriptions = readFileSync(
  new URL("../migrations/0003_push_subscriptions.sql", import.meta.url),
  "utf8",
);
const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const encrypt = new TextEncoder();

function createDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(schema);
  sqlite.exec(schemaCreatedAt);
  sqlite.exec(schemaPushSubscriptions);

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
    // D1 batch() is a single transaction. Running the statements synchronously keeps
    // concurrent requests serialized, matching D1's single-writer behavior.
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
          // Ignore rollback errors in the test shim.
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
  return Buffer.from(await crypto.subtle.digest("SHA-256", encrypt.encode(text))).toString("hex");
}

async function addOwner(sqlite, { id, handle, loginKey, revoked = 0 }) {
  sqlite
    .prepare(
      `INSERT INTO owners (id, handle, display_name, blurb, public_key, login_key_hash, created_at, revoked)
       VALUES (?, ?, ?, '', ?, ?, '2026-12-20T00:00:00Z', ?)`,
    )
    .run(
      id,
      handle,
      handle[0].toUpperCase() + handle.slice(1),
      b64([0x04, ...new Uint8Array(64).fill(7)]),
      await sha256Hex(loginKey),
      revoked,
    );
}

function addSubmission(sqlite, { id, ownerId, day, createdAt = null }) {
  sqlite
    .prepare(
      `INSERT INTO submissions (id, owner_id, ephemeral_pub, iv, ciphertext, day, created_at, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'new')`,
    )
    .run(
      id,
      ownerId,
      b64([0x04, ...new Uint8Array(64).fill(5)]),
      b64(new Uint8Array(12).fill(4)),
      b64(new Uint8Array(256 + 16).fill(3)),
      day,
      createdAt,
    );
}

function authHeader(handle, loginKey) {
  return `Gecret ${handle}:${loginKey}`;
}

async function call(env, path, { method = "GET", handle, loginKey, ip = "203.0.113.10", headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (handle !== undefined) requestHeaders.Authorization = authHeader(handle, loginKey);
  if (ip) requestHeaders["cf-connecting-ip"] = ip;
  const response = await worker.fetch(
    new Request(`https://gecret.test${path}`, { method, headers: requestHeaders }),
    env,
  );
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { response, body };
}

async function callJson(
  env,
  path,
  { method = "POST", body, handle, loginKey, ip = "203.0.113.10", headers = {} } = {},
) {
  const requestHeaders = { "Content-Type": "application/json", ...headers };
  if (handle !== undefined) requestHeaders.Authorization = authHeader(handle, loginKey);
  if (ip) requestHeaders["cf-connecting-ip"] = ip;
  const response = await worker.fetch(
    new Request(`https://gecret.test${path}`, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
  let responseBody = null;
  try {
    responseBody = await response.json();
  } catch {
    responseBody = null;
  }
  return { response, body: responseBody };
}

async function makePublicKey() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  return b64(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
}

function isoSeconds(ms) {
  return `${new Date(ms).toISOString().slice(0, 19)}Z`;
}

async function addInvite(sqlite, code, { createdAt = isoSeconds(Date.now()), usedAt = null } = {}) {
  const codeHash = await sha256Hex(code);
  sqlite
    .prepare("INSERT INTO invites (code_hash, created_at, used_at) VALUES (?, ?, ?)")
    .run(codeHash, createdAt, usedAt);
  return codeHash;
}

const ALICE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BOB_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ALICE_KEY = "alice-login-key-000000000000000000000000000000";
const BOB_KEY = "bob-login-key-00000000000000000000000000000000";

test("parseAuthHeader only accepts the Gecret scheme with a lowercase handle", () => {
  assert.deepEqual(parseAuthHeader(authHeader("alice", "abc_DEF-123")), {
    handle: "alice",
    loginKey: "abc_DEF-123",
  });
  assert.equal(parseAuthHeader(undefined), null);
  assert.equal(parseAuthHeader(""), null);
  assert.equal(parseAuthHeader("Bearer alice:key"), null);
  assert.equal(parseAuthHeader("Gecret Alice:key"), null, "handles are lowercase");
  assert.equal(parseAuthHeader("Gecret alice:"), null);
  assert.equal(parseAuthHeader("Gecret alice:key with spaces"), null);
});

test("timingSafeEqualHex compares full 64-char hashes", () => {
  const a = "a".repeat(64);
  assert.equal(timingSafeEqualHex(a, "a".repeat(64)), true);
  assert.equal(timingSafeEqualHex(a, `${"a".repeat(63)}b`), false);
  assert.equal(timingSafeEqualHex(a, "a".repeat(63)), false);
  assert.equal(timingSafeEqualHex(a, null), false);
});

test("inbox auth returns the same 401 for wrong handle, wrong key, bad header and revoked owners", async () => {
  const { sqlite, d1 } = createDb();
  await addOwner(sqlite, { id: ALICE_ID, handle: "alice", loginKey: ALICE_KEY });
  await addOwner(sqlite, { id: BOB_ID, handle: "bob", loginKey: BOB_KEY, revoked: 1 });
  addSubmission(sqlite, {
    id: "00000000-0000-4000-8000-000000000001",
    ownerId: ALICE_ID,
    day: "2026-12-27",
  });
  const env = createEnv(d1);

  const missing = await call(env, "/api/inbox");
  const wrongHandle = await call(env, "/api/inbox", { handle: "nobody", loginKey: ALICE_KEY });
  const wrongKey = await call(env, "/api/inbox", { handle: "alice", loginKey: "wrong-key" });
  const revoked = await call(env, "/api/inbox", { handle: "bob", loginKey: BOB_KEY });
  const malformed = await call(env, "/api/inbox", { headers: { Authorization: "Bearer nope" } });
  const queryOnly = await call(
    env,
    `/api/inbox?handle=alice&loginKey=${encodeURIComponent(ALICE_KEY)}`,
  );

  for (const result of [missing, wrongHandle, wrongKey, revoked, malformed, queryOnly]) {
    assert.equal(result.response.status, 401);
    assert.deepEqual(result.body, { error: "unauthorized" });
  }

  const ok = await call(env, "/api/inbox", { handle: "alice", loginKey: ALICE_KEY });
  assert.equal(ok.response.status, 200);
  assert.equal(ok.body.messages.length, 1);
});

test("inbox fails closed without RATE_LIMIT_SECRET", async () => {
  const { sqlite, d1 } = createDb();
  await addOwner(sqlite, { id: ALICE_ID, handle: "alice", loginKey: ALICE_KEY });
  const env = createEnv(d1, { RATE_LIMIT_SECRET: "" });
  const result = await call(env, "/api/inbox", { handle: "alice", loginKey: ALICE_KEY });
  assert.equal(result.response.status, 500);
  assert.deepEqual(result.body, { error: "server_error" });
});

test("inbox returns only the owner's messages, newest first, paginated by cursor", async () => {
  const { sqlite, d1 } = createDb();
  await addOwner(sqlite, { id: ALICE_ID, handle: "alice", loginKey: ALICE_KEY });
  await addOwner(sqlite, { id: BOB_ID, handle: "bob", loginKey: BOB_KEY });
  const env = createEnv(d1);

  const aliceMessages = [
    ["00000000-0000-4000-8000-000000000005", "2026-12-27"],
    ["00000000-0000-4000-8000-000000000001", "2026-12-27"],
    ["00000000-0000-4000-8000-000000000009", "2026-12-26"],
    ["00000000-0000-4000-8000-000000000004", "2026-12-25"],
    ["00000000-0000-4000-8000-000000000002", "2026-12-24"],
  ];
  for (const [id, day] of aliceMessages) {
    addSubmission(sqlite, { id, ownerId: ALICE_ID, day });
  }
  addSubmission(sqlite, {
    id: "00000000-0000-4000-8000-000000000099",
    ownerId: BOB_ID,
    day: "2026-12-28",
  });

  const expectedOrder = [
    "00000000-0000-4000-8000-000000000005",
    "00000000-0000-4000-8000-000000000001",
    "00000000-0000-4000-8000-000000000009",
    "00000000-0000-4000-8000-000000000004",
    "00000000-0000-4000-8000-000000000002",
  ];

  const seen = [];
  let cursor = null;
  for (let page = 0; page < 3; page += 1) {
    const path = `/api/inbox?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const result = await call(env, path, { handle: "alice", loginKey: ALICE_KEY });
    assert.equal(result.response.status, 200);
    assert.ok(Array.isArray(result.body.messages));
    for (const message of result.body.messages) {
      assert.deepEqual(Object.keys(message).sort(), [
        "ciphertext",
        "created_at",
        "day",
        "ephemeral_pub",
        "id",
        "iv",
      ]);
      assert.equal(message.created_at, null);
      seen.push(message.id);
    }
    if (page < 2) {
      assert.ok(result.body.next_cursor, "expected a next cursor before the last page");
    } else {
      assert.equal(result.body.next_cursor, null);
    }
    cursor = result.body.next_cursor;
  }
  assert.deepEqual(seen, expectedOrder);
  assert.ok(!seen.includes("00000000-0000-4000-8000-000000000099"), "bob's message is not listed");

  const invalidLimit = await call(env, "/api/inbox?limit=0", { handle: "alice", loginKey: ALICE_KEY });
  assert.equal(invalidLimit.response.status, 400);
  const tooBig = await call(env, "/api/inbox?limit=100", { handle: "alice", loginKey: ALICE_KEY });
  assert.equal(tooBig.response.status, 400);
  const badCursor = await call(env, "/api/inbox?cursor=nope", { handle: "alice", loginKey: ALICE_KEY });
  assert.equal(badCursor.response.status, 400);

  const bob = await call(env, "/api/inbox", { handle: "bob", loginKey: BOB_KEY });
  assert.equal(bob.response.status, 200);
  assert.deepEqual(
    bob.body.messages.map((message) => message.id),
    ["00000000-0000-4000-8000-000000000099"],
  );
});

test("inbox orders and paginates exact timestamps mixed with legacy day-only rows", async () => {
  const { sqlite, d1 } = createDb();
  await addOwner(sqlite, { id: ALICE_ID, handle: "alice", loginKey: ALICE_KEY });
  const env = createEnv(d1);

  addSubmission(sqlite, {
    id: "00000000-0000-4000-8000-000000000001",
    ownerId: ALICE_ID,
    day: "2026-12-29",
  });
  addSubmission(sqlite, {
    id: "00000000-0000-4000-8000-000000000002",
    ownerId: ALICE_ID,
    day: "2026-12-31",
  });
  addSubmission(sqlite, {
    id: "00000000-0000-4000-8000-000000000003",
    ownerId: ALICE_ID,
    day: "2026-12-31",
    createdAt: "2026-12-31T08:00:00.000Z",
  });
  addSubmission(sqlite, {
    id: "00000000-0000-4000-8000-000000000004",
    ownerId: ALICE_ID,
    day: "2026-12-31",
    createdAt: "2026-12-31T09:30:00.000Z",
  });
  addSubmission(sqlite, {
    id: "00000000-0000-4000-8000-000000000005",
    ownerId: ALICE_ID,
    day: "2026-12-30",
    createdAt: "2026-12-30T23:59:59.999Z",
  });
  addSubmission(sqlite, {
    id: "00000000-0000-4000-8000-000000000006",
    ownerId: ALICE_ID,
    day: "2026-12-31",
    createdAt: "2026-12-31T08:00:00.000Z", // same instant: id DESC breaks the tie
  });

  const expected = [
    ["00000000-0000-4000-8000-000000000004", "2026-12-31T09:30:00.000Z"],
    ["00000000-0000-4000-8000-000000000006", "2026-12-31T08:00:00.000Z"],
    ["00000000-0000-4000-8000-000000000003", "2026-12-31T08:00:00.000Z"],
    ["00000000-0000-4000-8000-000000000002", null],
    ["00000000-0000-4000-8000-000000000005", "2026-12-30T23:59:59.999Z"],
    ["00000000-0000-4000-8000-000000000001", null],
  ];

  const seen = [];
  let cursor = null;
  for (let page = 0; page < 3; page += 1) {
    const path = `/api/inbox?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const result = await call(env, path, { handle: "alice", loginKey: ALICE_KEY });
    assert.equal(result.response.status, 200);
    for (const message of result.body.messages) {
      seen.push([message.id, message.created_at]);
    }
    cursor = result.body.next_cursor;
  }
  assert.deepEqual(seen, expected);
  assert.equal(cursor, null);

  // Legacy day-only cursors still work.
  const legacyCursor = `2026-12-31:00000000-0000-4000-8000-000000000003`;
  const afterLegacy = await call(
    env,
    `/api/inbox?limit=10&cursor=${encodeURIComponent(legacyCursor)}`,
    { handle: "alice", loginKey: ALICE_KEY },
  );
  assert.equal(afterLegacy.response.status, 200);
  assert.deepEqual(
    afterLegacy.body.messages.map((message) => message.id),
    [
      "00000000-0000-4000-8000-000000000002",
      "00000000-0000-4000-8000-000000000005",
      "00000000-0000-4000-8000-000000000001",
    ],
  );
});

test("migration 0002 adds nullable created_at without disturbing existing rows", () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  sqlite.exec(schema);
  sqlite
    .prepare(
      `INSERT INTO owners (id, handle, display_name, blurb, public_key, login_key_hash, created_at, revoked)
       VALUES (?, 'alice', 'Alice', '', ?, ?, '2026-12-20T00:00:00Z', 0)`,
    )
    .run(
      ALICE_ID,
      b64([0x04, ...new Uint8Array(64).fill(7)]),
      "a".repeat(64),
    );
  sqlite
    .prepare(
      `INSERT INTO submissions (id, owner_id, ephemeral_pub, iv, ciphertext, day, status)
       VALUES (?, ?, ?, ?, ?, '2026-12-29', 'new')`,
    )
    .run(
      "00000000-0000-4000-8000-000000000001",
      ALICE_ID,
      b64([0x04, ...new Uint8Array(64).fill(5)]),
      b64(new Uint8Array(12).fill(4)),
      b64(new Uint8Array(256 + 16).fill(3)),
    );

  sqlite.exec(schemaCreatedAt);
  const row = sqlite.prepare("SELECT * FROM submissions").get();
  assert.equal(row.day, "2026-12-29");
  assert.equal(row.created_at, null);
});

test("submit stores the server-set created_at and inbox returns it", async () => {
  const { sqlite, d1 } = createDb();
  await addOwner(sqlite, { id: ALICE_ID, handle: "alice", loginKey: ALICE_KEY });
  const env = createEnv(d1);
  const originalFetch = globalThis.fetch;
  const before = Date.now();
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).startsWith("https://challenges.cloudflare.com/")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return originalFetch(url, init);
    };
    const result = await callJson(env, "/api/submit", {
      body: {
        handle: "alice",
        ephemeral_pub: b64([0x04, ...new Uint8Array(64).fill(7)]),
        iv: b64(new Uint8Array(12).fill(3)),
        ciphertext: b64(new Uint8Array(256 + 16).fill(9)),
        turnstileToken: "XXXX.DUMMY.TOKEN.XXXX",
      },
      ip: "203.0.113.9",
    });
    assert.equal(result.response.status, 201);
    assert.deepEqual(result.body, { ok: true });
  } finally {
    globalThis.fetch = originalFetch;
  }
  const after = Date.now();

  const row = sqlite.prepare("SELECT * FROM submissions").get();
  assert.ok(row.created_at, "created_at must be stored by the server");
  const createdMs = Date.parse(row.created_at);
  assert.ok(createdMs >= before && createdMs <= after);
  assert.equal(row.created_at, new Date(createdMs).toISOString());
  assert.equal(row.day, utcDayString(createdMs));

  const inbox = await call(env, "/api/inbox", { handle: "alice", loginKey: ALICE_KEY });
  assert.equal(inbox.response.status, 200);
  assert.equal(inbox.body.messages.length, 1);
  assert.equal(inbox.body.messages[0].created_at, row.created_at);
  assert.equal(inbox.body.messages[0].day, row.day);
});

test("delete is scoped to the authenticated owner and requires auth", async () => {
  const { sqlite, d1 } = createDb();
  await addOwner(sqlite, { id: ALICE_ID, handle: "alice", loginKey: ALICE_KEY });
  await addOwner(sqlite, { id: BOB_ID, handle: "bob", loginKey: BOB_KEY });
  const msgAlice = "11111111-1111-4111-8111-111111111111";
  const msgBob = "22222222-2222-4222-8222-222222222222";
  addSubmission(sqlite, { id: msgAlice, ownerId: ALICE_ID, day: "2026-12-27" });
  addSubmission(sqlite, { id: msgBob, ownerId: BOB_ID, day: "2026-12-27" });
  const env = createEnv(d1);

  const exists = (id) =>
    Boolean(sqlite.prepare("SELECT 1 AS found FROM submissions WHERE id = ?").get(id));

  const noAuth = await call(env, `/api/inbox/${msgAlice}`, { method: "DELETE" });
  assert.equal(noAuth.response.status, 401);
  assert.equal(exists(msgAlice), true);

  const bobDeletesAlice = await call(env, `/api/inbox/${msgAlice}`, {
    method: "DELETE",
    handle: "bob",
    loginKey: BOB_KEY,
  });
  assert.equal(bobDeletesAlice.response.status, 404);
  assert.deepEqual(bobDeletesAlice.body, { error: "not_found" });
  assert.equal(exists(msgAlice), true, "alice's message must survive bob's delete");

  const aliceDeletesAlice = await call(env, `/api/inbox/${msgAlice}`, {
    method: "DELETE",
    handle: "alice",
    loginKey: ALICE_KEY,
  });
  assert.equal(aliceDeletesAlice.response.status, 200);
  assert.deepEqual(aliceDeletesAlice.body, { ok: true });
  assert.equal(exists(msgAlice), false);

  const again = await call(env, `/api/inbox/${msgAlice}`, {
    method: "DELETE",
    handle: "alice",
    loginKey: ALICE_KEY,
  });
  assert.equal(again.response.status, 404);

  const badId = await call(env, "/api/inbox/not-a-uuid", {
    method: "DELETE",
    handle: "alice",
    loginKey: ALICE_KEY,
  });
  assert.equal(badId.response.status, 404);
  assert.equal(exists(msgBob), true);

  const wrongMethod = await call(env, `/api/inbox/${msgBob}`, {
    method: "GET",
    handle: "bob",
    loginKey: BOB_KEY,
  });
  assert.equal(wrongMethod.response.status, 405);
  assert.equal(wrongMethod.response.headers.get("Allow"), "DELETE");
});

test("failed logins are rate limited in HMAC buckets without storing the raw IP", async () => {
  const { sqlite, d1 } = createDb();
  await addOwner(sqlite, { id: ALICE_ID, handle: "alice", loginKey: ALICE_KEY });
  const env = createEnv(d1);
  const attackerIp = "198.51.100.77";

  // A request with no Authorization header is not a login attempt.
  const unauthenticated = await call(env, "/api/inbox", { ip: attackerIp });
  assert.equal(unauthenticated.response.status, 401);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM rate_limits").get().n, 0);

  for (let attempt = 1; attempt <= RATE_LIMITS.failedLoginsPerHour; attempt += 1) {
    const result = await call(env, "/api/inbox", {
      handle: "alice",
      loginKey: "definitely-wrong",
      ip: attackerIp,
    });
    assert.equal(result.response.status, 401, `attempt ${attempt}`);
  }

  const blocked = await call(env, "/api/inbox", {
    handle: "alice",
    loginKey: ALICE_KEY,
    ip: attackerIp,
  });
  assert.equal(blocked.response.status, 429);
  assert.deepEqual(blocked.body, { error: "rate_limited" });
  assert.ok(Number(blocked.response.headers.get("Retry-After")) >= 1);

  const rows = sqlite.prepare("SELECT bucket, count FROM rate_limits").all();
  assert.equal(rows.length, 1);
  assert.match(rows[0].bucket, /^[0-9a-f]{64}$/);
  assert.ok(!rows[0].bucket.includes(attackerIp));
  assert.ok(!rows[0].bucket.includes("alice"));
  assert.equal(rows[0].count, RATE_LIMITS.failedLoginsPerHour);

  // A different IP is unaffected.
  const otherIp = await call(env, "/api/inbox", {
    handle: "alice",
    loginKey: ALICE_KEY,
    ip: "203.0.113.55",
  });
  assert.equal(otherIp.response.status, 200);
});

test("setup creates an owner and consumes the invite atomically", async () => {
  const { sqlite, d1 } = createDb();
  const env = createEnv(d1);
  const code = `invite_${"A".repeat(40)}`;
  const codeHash = await addInvite(sqlite, code);
  const publicKey = await makePublicKey();
  const loginKeyHash = await sha256Hex("new-owner-login-key");

  const result = await callJson(env, "/api/setup", {
    body: {
      invite_code: code,
      handle: "newowner",
      display_name: "  New Owner  ",
      blurb: "  Ask me anything  ",
      public_key: publicKey,
      login_key_hash: loginKeyHash,
    },
  });

  assert.equal(result.response.status, 201);
  assert.deepEqual(result.body, { ok: true });

  const owner = sqlite.prepare("SELECT * FROM owners WHERE handle = ?").get("newowner");
  assert.ok(owner);
  assert.equal(owner.display_name, "New Owner");
  assert.equal(owner.blurb, "Ask me anything");
  assert.equal(owner.public_key, publicKey);
  assert.equal(owner.login_key_hash, loginKeyHash);
  assert.equal(owner.revoked, 0);

  const invite = sqlite.prepare("SELECT * FROM invites WHERE code_hash = ?").get(codeHash);
  assert.ok(invite.used_at, "invite must be marked used");
  assert.ok(!JSON.stringify(owner).includes("new-owner-login-key"));
});

test("setup rejects malformed payloads and invalid public keys without using the invite", async () => {
  const { sqlite, d1 } = createDb();
  const env = createEnv(d1);
  const code = `invite_${"B".repeat(40)}`;
  const codeHash = await addInvite(sqlite, code);
  const publicKey = await makePublicKey();
  const base = {
    invite_code: code,
    handle: "valid_handle",
    display_name: "Valid Name",
    blurb: "Valid blurb",
    public_key: publicKey,
    login_key_hash: await sha256Hex("some-login-key"),
  };

  const invalidPoints = [
    b64([0x04, ...new Uint8Array(64).fill(7)]), // 65 bytes, but not a valid P-256 point
    b64(new Uint8Array(64).fill(4)), // wrong length
    "not base64!",
  ];
  const cases = [
    ["uppercase handle", { handle: "Valid_Handle" }],
    ["short handle", { handle: "ab" }],
    ["empty display name", { display_name: "   " }],
    ["long display name", { display_name: "x".repeat(61) }],
    ["long blurb", { blurb: "x".repeat(201) }],
    ["control character", { blurb: "line\nbreak" }],
    ["uppercase login hash", { login_key_hash: "A".repeat(64) }],
    ["short login hash", { login_key_hash: "abc" }],
    ["short invite code", { invite_code: "short" }],
    ["invalid public key point", { public_key: invalidPoints[0] }],
    ["short public key", { public_key: invalidPoints[1] }],
    ["bad public key base64", { public_key: invalidPoints[2] }],
    ["non-object body", null],
  ];

  for (const [label, override] of cases) {
    const body = override === null ? "not-an-object" : { ...base, ...override };
    const result = await callJson(env, "/api/setup", { body });
    assert.equal(result.response.status, 400, label);
    assert.deepEqual(result.body, { error: "invalid_request" }, label);
  }

  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM owners").get().n, 0);
  assert.equal(
    sqlite.prepare("SELECT used_at FROM invites WHERE code_hash = ?").get(codeHash).used_at,
    null,
  );
});

test("setup rejects used and expired invites, but accepts a fresh invite", async () => {
  const { sqlite, d1 } = createDb();
  const env = createEnv(d1);
  const publicKey = await makePublicKey();
  const loginKeyHash = await sha256Hex("login-key");

  const expiredCode = `expired_${"C".repeat(40)}`;
  const expiredHash = await addInvite(sqlite, expiredCode, {
    createdAt: isoSeconds(Date.now() - 8 * 86_400_000),
  });
  const expired = await callJson(env, "/api/setup", {
    body: {
      invite_code: expiredCode,
      handle: "expired_owner",
      display_name: "Expired",
      blurb: "",
      public_key: publicKey,
      login_key_hash: loginKeyHash,
    },
  });
  assert.equal(expired.response.status, 410);
  assert.deepEqual(expired.body, { error: "invite_invalid" });
  assert.equal(
    sqlite.prepare("SELECT used_at FROM invites WHERE code_hash = ?").get(expiredHash).used_at,
    null,
  );

  const usedCode = `used_${"D".repeat(40)}`;
  const usedHash = await addInvite(sqlite, usedCode, { usedAt: isoSeconds(Date.now()) });
  const used = await callJson(env, "/api/setup", {
    body: {
      invite_code: usedCode,
      handle: "used_owner",
      display_name: "Used",
      blurb: "",
      public_key: publicKey,
      login_key_hash: loginKeyHash,
    },
  });
  assert.equal(used.response.status, 410);
  assert.equal(
    sqlite.prepare("SELECT used_at FROM invites WHERE code_hash = ?").get(usedHash).used_at !== null,
    true,
  );

  const freshCode = `fresh_${"E".repeat(40)}`;
  await addInvite(sqlite, freshCode, {
    createdAt: isoSeconds(Date.now() - 6 * 86_400_000),
  });
  const fresh = await callJson(env, "/api/setup", {
    body: {
      invite_code: freshCode,
      handle: "fresh_owner",
      display_name: "Fresh",
      blurb: "",
      public_key: publicKey,
      login_key_hash: loginKeyHash,
    },
  });
  assert.equal(fresh.response.status, 201);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM owners").get().n, 1);
});

test("a taken handle returns 409 without consuming the invite, and the same keys can pick another handle", async () => {
  const { sqlite, d1 } = createDb();
  const env = createEnv(d1);
  await addOwner(sqlite, { id: ALICE_ID, handle: "alice", loginKey: ALICE_KEY });
  const code = `invite_${"F".repeat(40)}`;
  const codeHash = await addInvite(sqlite, code);
  const publicKey = await makePublicKey();
  const loginKeyHash = await sha256Hex("same-login-key");

  const taken = await callJson(env, "/api/setup", {
    body: {
      invite_code: code,
      handle: "alice",
      display_name: "Another Alice",
      blurb: "",
      public_key: publicKey,
      login_key_hash: loginKeyHash,
    },
  });
  assert.equal(taken.response.status, 409);
  assert.deepEqual(taken.body, { error: "handle_taken" });
  assert.equal(
    sqlite.prepare("SELECT used_at FROM invites WHERE code_hash = ?").get(codeHash).used_at,
    null,
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM owners").get().n, 1);

  const retry = await callJson(env, "/api/setup", {
    body: {
      invite_code: code,
      handle: "alice_two",
      display_name: "Another Alice",
      blurb: "",
      public_key: publicKey,
      login_key_hash: loginKeyHash,
    },
  });
  assert.equal(retry.response.status, 201);
  const owner = sqlite.prepare("SELECT * FROM owners WHERE handle = ?").get("alice_two");
  assert.equal(owner.public_key, publicKey);
  assert.equal(owner.login_key_hash, loginKeyHash);
  assert.ok(sqlite.prepare("SELECT used_at FROM invites WHERE code_hash = ?").get(codeHash).used_at);
});

test("concurrent setup requests with the same invite succeed only once", async () => {
  const { sqlite, d1 } = createDb();
  const env = createEnv(d1);
  const code = `invite_${"G".repeat(40)}`;
  const codeHash = await addInvite(sqlite, code);
  const [publicKeyA, publicKeyB] = await Promise.all([makePublicKey(), makePublicKey()]);
  const [hashA, hashB] = await Promise.all([sha256Hex("login-key-a"), sha256Hex("login-key-b")]);

  const [resultA, resultB] = await Promise.all([
    callJson(env, "/api/setup", {
      body: {
        invite_code: code,
        handle: "race_a",
        display_name: "Race A",
        blurb: "",
        public_key: publicKeyA,
        login_key_hash: hashA,
      },
    }),
    callJson(env, "/api/setup", {
      body: {
        invite_code: code,
        handle: "race_b",
        display_name: "Race B",
        blurb: "",
        public_key: publicKeyB,
        login_key_hash: hashB,
      },
    }),
  ]);

  const statuses = [resultA.response.status, resultB.response.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 410]);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM owners").get().n, 1);
  assert.ok(sqlite.prepare("SELECT used_at FROM invites WHERE code_hash = ?").get(codeHash).used_at);
});

test("reset replaces keys, deletes only that owner's messages, and invalidates old credentials", async () => {
  const { sqlite, d1 } = createDb();
  await addOwner(sqlite, { id: ALICE_ID, handle: "alice", loginKey: ALICE_KEY });
  await addOwner(sqlite, { id: BOB_ID, handle: "bob", loginKey: BOB_KEY });
  const aliceMsg = "11111111-1111-4111-8111-111111111111";
  const bobMsg = "22222222-2222-4222-8222-222222222222";
  addSubmission(sqlite, { id: aliceMsg, ownerId: ALICE_ID, day: "2026-12-29" });
  addSubmission(sqlite, { id: bobMsg, ownerId: BOB_ID, day: "2026-12-29" });
  const env = createEnv(d1);
  const newPublicKey = await makePublicKey();
  const newLoginHash = await sha256Hex("new-alice-login-key");
  const newBody = { public_key: newPublicKey, login_key_hash: newLoginHash };

  const noAuth = await callJson(env, "/api/inbox/reset", { body: newBody });
  assert.equal(noAuth.response.status, 401);

  const badBody = await callJson(env, "/api/inbox/reset", {
    handle: "alice",
    loginKey: ALICE_KEY,
    body: { ...newBody, public_key: "not-base64" },
  });
  assert.equal(badBody.response.status, 400);
  assert.equal(
    sqlite.prepare("SELECT public_key, login_key_hash FROM owners WHERE id = ?").get(ALICE_ID)
      .login_key_hash,
    await sha256Hex(ALICE_KEY),
  );
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM submissions").get().n, 2);

  const reset = await callJson(env, "/api/inbox/reset", {
    handle: "alice",
    loginKey: ALICE_KEY,
    body: newBody,
  });
  assert.equal(reset.response.status, 200);
  assert.deepEqual(reset.body, { ok: true });

  const alice = sqlite.prepare("SELECT public_key, login_key_hash FROM owners WHERE id = ?").get(ALICE_ID);
  assert.equal(alice.public_key, newPublicKey);
  assert.equal(alice.login_key_hash, newLoginHash);
  assert.equal(sqlite.prepare("SELECT 1 AS found FROM submissions WHERE id = ?").get(aliceMsg), undefined);
  assert.ok(sqlite.prepare("SELECT 1 AS found FROM submissions WHERE id = ?").get(bobMsg));

  const oldKey = await call(env, "/api/inbox", { handle: "alice", loginKey: ALICE_KEY });
  assert.equal(oldKey.response.status, 401);
  const newKey = await call(env, "/api/inbox", { handle: "alice", loginKey: "new-alice-login-key" });
  assert.equal(newKey.response.status, 200);
  assert.deepEqual(newKey.body.messages, []);

  const bob = await call(env, "/api/inbox", { handle: "bob", loginKey: BOB_KEY });
  assert.equal(bob.response.status, 200);
  assert.deepEqual(
    bob.body.messages.map((message) => message.id),
    [bobMsg],
  );

  const wrongMethod = await call(env, "/api/inbox/reset");
  assert.equal(wrongMethod.response.status, 405);
  assert.equal(wrongMethod.response.headers.get("Allow"), "POST");
});

test("cleanup deletes only expired unused invites and keeps valid or used ones", async () => {
  const { sqlite, d1 } = createDb();
  const env = createEnv(d1);
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  assert.equal(inviteCutoffIso(now), "2026-12-23T12:00:00Z");

  const expiredCode = `cleanup_expired_${"H".repeat(30)}`;
  const validCode = `cleanup_valid_${"I".repeat(32)}`;
  const usedCode = `cleanup_used_${"J".repeat(33)}`;
  const expiredHash = await addInvite(sqlite, expiredCode, {
    createdAt: isoSeconds(now - 7 * 86_400_000 - 1000),
  });
  const validHash = await addInvite(sqlite, validCode, {
    createdAt: isoSeconds(now - 7 * 86_400_000 + 60_000),
  });
  const usedHash = await addInvite(sqlite, usedCode, {
    createdAt: isoSeconds(now - 30 * 86_400_000),
    usedAt: isoSeconds(now - 25 * 86_400_000),
  });

  await runCleanup(env, now);

  assert.equal(sqlite.prepare("SELECT 1 AS found FROM invites WHERE code_hash = ?").get(expiredHash), undefined);
  assert.ok(sqlite.prepare("SELECT 1 AS found FROM invites WHERE code_hash = ?").get(validHash));
  assert.ok(sqlite.prepare("SELECT 1 AS found FROM invites WHERE code_hash = ?").get(usedHash));
});

test("setup/reset payload parsers reject non-object and missing fields", async () => {
  assert.equal(await parseSetupPayload(null), null);
  assert.equal(await parseSetupPayload([]), null);
  assert.equal(await parseResetPayload(null), null);
  assert.equal(await parseResetPayload({ public_key: "", login_key_hash: "" }), null);
});
