#!/usr/bin/env node
/**
 * TEMPORARY test tool: create an owner in the REMOTE D1 database.
 * To be replaced by the invite + setup flow.
 *
 *   npm run owner:remote -- <handle> "<display name>" ["blurb"]
 *
 * Generates an ECDH P-256 keypair locally, stores only the public key (raw, base64)
 * plus a SHA-256 hash of a random login key, and prints the private key ONCE. The
 * private key is never stored or sent to the database. Asks for confirmation before
 * touching the remote database.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const DB_NAME = "gecret-db"; // keep in sync with wrangler.jsonc
const HANDLE_RE = /^[a-z0-9_]{3,20}$/;
const { subtle } = globalThis.crypto;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function confirm(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.once("close", () => {
      if (!answered) resolve(false);
    });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      resolve(/^(y|yes)$/i.test(answer.trim()));
    });
  });
}

const [rawHandle = "", rawName = "", rawBlurb = ""] = process.argv.slice(2);
const handle = rawHandle.trim().toLowerCase();
const displayName = rawName.trim();
const blurb = rawBlurb.trim();

if (!HANDLE_RE.test(handle)) {
  fail(
    'Usage: npm run owner:remote -- <handle> "<display name>" ["blurb"]\nHandle must be 3-20 characters: a-z, 0-9, _',
  );
}
if (!displayName || displayName.length > 60) {
  fail("Display name is required and must be 60 characters or fewer.");
}
if (blurb.length > 200) fail("Blurb must be 200 characters or fewer.");
if (/[\u0000-\u001f\u007f]/.test(displayName + blurb)) fail("Control characters are not allowed.");

const wranglerBin = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
if (!existsSync(wranglerBin)) fail("wrangler is not installed. Run `npm install` first.");

const confirmed = await confirm(
  `\nThis will create owner @${handle} ("${displayName}") in the REMOTE D1 database (${DB_NAME}).\n` +
    "Continue? [y/N] ",
);
if (!confirmed) fail("Aborted. Nothing was written to the remote database.");

// 1. Keypair. Only the public key goes into the database.
const keyPair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const publicKeyB64 = Buffer.from(await subtle.exportKey("raw", keyPair.publicKey)).toString("base64");
const privateKeyPkcs8 = Buffer.from(await subtle.exportKey("pkcs8", keyPair.privateKey));

// 2. Login key (for the future owner login): store only its SHA-256 hash. Shown once.
const loginKey = randomBytes(32).toString("base64url");
const loginKeyHash = Buffer.from(
  await subtle.digest("SHA-256", new TextEncoder().encode(loginKey)),
).toString("hex");

// 3. Insert via wrangler into remote D1. Values are escaped as SQL string literals.
const sqlString = (value) => `'${value.replaceAll("'", "''")}'`;
const nowIso = new Date().toISOString();
const sql =
  "INSERT INTO owners (id, handle, display_name, blurb, public_key, login_key_hash, created_at, revoked) VALUES (" +
  [
    randomUUID(),
    handle,
    displayName,
    blurb,
    publicKeyB64,
    loginKeyHash,
    nowIso,
  ]
    .map(sqlString)
    .join(", ") +
  ", 0)";

try {
  execFileSync(
    process.execPath,
    [wranglerBin, "d1", "execute", DB_NAME, "--remote", "--yes", "--command", sql],
    {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    },
  );
} catch (error) {
  const details = String(error.stderr || error.stdout || error.message || "").trim();
  if (/no such table/i.test(details)) {
    fail("Remote database is not migrated yet. Run: npm run db:migrate:remote");
  }
  if (/UNIQUE constraint failed/i.test(details)) {
    fail(`Handle "${handle}" already exists in the remote database.`);
  }
  fail(`Could not insert the remote owner:\n${details}`);
}

console.log(`\nCreated REMOTE test owner @${handle} (${displayName})`);
console.log(`Public key:  ${publicKeyB64}`);
console.log("\nPrivate key (PKCS#8 base64) — shown ONCE. Keep it secret and out of git:");
console.log(privateKeyPkcs8.toString("base64"));
console.log(`\nLogin key (shown once, for the future owner login): ${loginKey}`);
console.log(`\nLive link: https://gecret.gecapps.workers.dev/to/${handle}\n`);
console.log("Temporary test tool — remove with: npm run owner:remove -- " + handle + "\n");
