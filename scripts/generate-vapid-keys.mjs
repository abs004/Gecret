#!/usr/bin/env node
/**
 * Generate a local VAPID key pair for Web Push.
 *
 *   npm run vapid:keys
 *
 * Prints:
 *  - VAPID_PRIVATE_KEY: a P-256 JWK JSON string for `wrangler secret put VAPID_PRIVATE_KEY`
 *    (or local .dev.vars). Keep it secret; never commit it.
 *  - VITE_VAPID_PUBLIC_KEY: the base64url raw P-256 public key for `.env.production`
 *    (public value, safe in the frontend bundle).
 *
 * Nothing is written to disk. Store the private key once and treat it like a password.
 */
import { generateKeyPairSync } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateJwk = privateKey.export({ format: "jwk" });
const publicJwk = publicKey.export({ format: "jwk" });

const x = Buffer.from(publicJwk.x, "base64url");
const y = Buffer.from(publicJwk.y, "base64url");
if (x.length !== 32 || y.length !== 32) {
  console.error("Unexpected P-256 key size; aborting.");
  process.exit(1);
}

const rawPublic = Buffer.concat([Buffer.from([0x04]), x, y]);
const publicKeyB64Url = rawPublic.toString("base64url");
const vapidPrivateKey = JSON.stringify({
  kty: "EC",
  crv: "P-256",
  x: privateJwk.x,
  y: privateJwk.y,
  d: privateJwk.d,
});

console.log("\nGenerated a new VAPID key pair. Keep the private key secret; it is shown only once.\n");
console.log("1. Set the Worker secret (production, paste when prompted):\n");
console.log("   npx wrangler secret put VAPID_PRIVATE_KEY\n");
console.log("   Value (single line):\n");
console.log(vapidPrivateKey);
console.log("\n   For local dev testing, add this line to .dev.vars (gitignored):\n");
console.log(`   VAPID_PRIVATE_KEY=${vapidPrivateKey}`);
console.log("\n2. Put the public key in .env.production, .env and .env.example:\n");
console.log(`   VITE_VAPID_PUBLIC_KEY=${publicKeyB64Url}`);
console.log(`\nRaw public key: ${publicKeyB64Url}\n`);
