#!/usr/bin/env node
/**
 * Create a one-time owner setup invite.
 *
 *   npm run invite:dev            (local D1, prints http://localhost:8787/setup#...)
 *   npm run invite:remote         (REMOTE D1, asks for confirmation first)
 *
 * Generates a random 32-byte invite code, stores ONLY its SHA-256 hash in the invites
 * table, and prints the /setup link (with the code in the URL fragment) once. The code
 * expires after 7 days if unused. Remote invites ask for an explicit `y` confirmation
 * before touching the database.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const DB_NAME = "gecret-db"; // keep in sync with wrangler.jsonc
const mode = process.argv[2];
const isRemote = mode === "remote";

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

if (mode !== "local" && mode !== "remote") {
  fail("Usage: npm run invite:dev  (local)  or  npm run invite:remote  (remote)");
}

const wranglerBin = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
if (!existsSync(wranglerBin)) fail("wrangler is not installed. Run `npm install` first.");

if (isRemote) {
  const confirmed = await confirm(
    `\nThis will create a one-time owner setup invite in the REMOTE D1 database (${DB_NAME}).\n` +
      "It expires after 7 days if unused. Continue? [y/N] ",
  );
  if (!confirmed) fail("Aborted. Nothing was written to the remote database.");
}

const code = randomBytes(32).toString("base64url");
const codeHash = createHash("sha256").update(code).digest("hex");
const createdAt = `${new Date().toISOString().slice(0, 19)}Z`;
const sqlString = (value) => `'${value.replaceAll("'", "''")}'`;
const sql =
  "INSERT INTO invites (code_hash, created_at, used_at) VALUES (" +
  [codeHash, createdAt].map(sqlString).join(", ") +
  ", NULL)";

const wranglerArgs = [wranglerBin, "d1", "execute", DB_NAME, isRemote ? "--remote" : "--local"];
if (isRemote) wranglerArgs.push("--yes");
wranglerArgs.push("--command", sql);

try {
  execFileSync(process.execPath, wranglerArgs, {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
} catch (error) {
  const details = String(error.stderr || error.stdout || error.message || "").trim();
  if (/no such table/i.test(details)) {
    fail(
      isRemote
        ? "Remote database is not migrated yet. Run: npm run db:migrate:remote"
        : "Local database is not migrated yet. Run: npm run db:migrate:local",
    );
  }
  fail(`Could not create the invite:\n${details}`);
}

const baseUrl = isRemote ? "https://gecret.gecapps.workers.dev" : "http://localhost:8787";
console.log(`\nCreated one-time owner invite in ${isRemote ? "REMOTE" : "local"} D1 (expires in 7 days if unused).`);
console.log(`\nSetup link (shown ONCE — keep it private):\n${baseUrl}/setup#${code}\n`);
console.log("Only the SHA-256 hash of this code is stored. Ask for a new invite if it expires or is used.\n");
