#!/usr/bin/env node
/**
 * Delete an owner, all of its submissions and its push subscriptions from the REMOTE
 * D1 database. New owners should normally be created through an invite and /setup.
 *
 *   npm run owner:remove -- <handle>
 *
 * Asks for an explicit y confirmation before touching the remote database. Expired
 * rate-limit buckets are left to expire (daily/hourly windows) or the daily cleanup.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const DB_NAME = "gecret-db"; // keep in sync with wrangler.jsonc
const HANDLE_RE = /^[a-z0-9_]{3,20}$/;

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

const [rawHandle = ""] = process.argv.slice(2);
const handle = rawHandle.trim().toLowerCase();

if (!HANDLE_RE.test(handle)) {
  fail("Usage: npm run owner:remove -- <handle>\nHandle must be 3-20 characters: a-z, 0-9, _");
}

const wranglerBin = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
if (!existsSync(wranglerBin)) fail("wrangler is not installed. Run `npm install` first.");

const confirmed = await confirm(
  `\nThis will DELETE owner @${handle}, ALL of its submissions and push subscriptions from the REMOTE D1 database (${DB_NAME}).\n` +
    "This cannot be undone. Continue? [y/N] ",
);
if (!confirmed) fail("Aborted. Nothing was changed in the remote database.");

const sqlString = (value) => `'${value.replaceAll("'", "''")}'`;
const ownerMatch = `SELECT id FROM owners WHERE handle = ${sqlString(handle)}`;
const sql =
  `DELETE FROM submissions WHERE owner_id IN (${ownerMatch}); ` +
  `DELETE FROM push_subscriptions WHERE owner_id IN (${ownerMatch}); ` +
  `DELETE FROM owners WHERE handle = ${sqlString(handle)};`;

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
  fail(`Could not remove the remote owner:\n${details}`);
}

console.log(
  `\nRemoved owner @${handle}, all of its submissions and push subscriptions from the REMOTE database.`,
);
console.log(`Rate-limit buckets for it will expire on their own (daily/hourly windows).\n`);
