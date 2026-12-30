import test from "node:test";
import assert from "node:assert/strict";
import { decryptWith, encryptFor } from "../src/lib/crypto.js";
import { decodeBase64Strict, privateKeyMatchesPublicKey } from "../src/lib/ownerKey.js";
import {
  buildRecoveryCode,
  decodeBase64UrlStrict,
  encodeBase64Url,
  generateOwnerCredentials,
  parseRecoveryCode,
  recoverOwnerCredentials,
  sha256Hex,
} from "../src/lib/recovery.js";

test("generateOwnerCredentials returns a non-extractable key, login key and gr1 recovery code", async () => {
  const creds = await generateOwnerCredentials();
  assert.equal(creds.privateKey.type, "private");
  assert.equal(creds.privateKey.extractable, false);
  assert.equal(creds.privateKey.algorithm.name, "ECDH");
  assert.equal(creds.privateKey.algorithm.namedCurve, "P-256");

  const publicBytes = decodeBase64Strict(creds.publicKey);
  assert.equal(publicBytes.length, 65);
  assert.equal(publicBytes[0], 0x04);
  assert.equal(await privateKeyMatchesPublicKey(creds.privateKey, creds.publicKey), true);

  assert.match(creds.loginKey, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(creds.loginKeyHash, await sha256Hex(creds.loginKey));
  assert.match(creds.loginKeyHash, /^[0-9a-f]{64}$/);
  assert.match(creds.recoveryCode, /^gr1\.[A-Za-z0-9_-]{86}$/);

  const parsed = parseRecoveryCode(creds.recoveryCode);
  assert.equal(parsed.loginKey, creds.loginKey);
  assert.equal(parsed.scalarBytes.length, 32);
  assert.equal(parsed.loginKeyRaw.length, 32);
  assert.equal(buildRecoveryCode(parsed.scalarBytes, parsed.loginKeyRaw), creds.recoveryCode);
});

test("a recovery code restores the same login key and a key that decrypts the inbox", async () => {
  const creds = await generateOwnerCredentials();
  const payload = await encryptFor(creds.publicKey, "Malayalam / Manglish / emoji test 🔐");
  const recovered = await recoverOwnerCredentials(creds.recoveryCode, creds.publicKey);

  assert.equal(recovered.loginKey, creds.loginKey);
  assert.equal(recovered.privateKey.type, "private");
  assert.equal(recovered.privateKey.extractable, false);
  assert.equal(await privateKeyMatchesPublicKey(recovered.privateKey, creds.publicKey), true);
  assert.equal(await decryptWith(recovered.privateKey, payload), "Malayalam / Manglish / emoji test 🔐");

  // Pasting with whitespace/newlines still works.
  const wrapped = `  ${creds.recoveryCode.slice(0, 20)}\n  ${creds.recoveryCode.slice(20)}  `;
  const recoveredWrapped = await recoverOwnerCredentials(wrapped, creds.publicKey);
  assert.equal(recoveredWrapped.loginKey, creds.loginKey);
});

test("recovery code rejects a different owner's public key and invalid encodings", async () => {
  const owner = await generateOwnerCredentials();
  const stranger = await generateOwnerCredentials();

  await assert.rejects(
    () => recoverOwnerCredentials(owner.recoveryCode, stranger.publicKey),
    /match|Invalid|key/i,
  );

  const valid = owner.recoveryCode;
  for (const bad of ["", "gr1.", "gr1.!!!!", "gr2.abc", `${valid}A`]) {
    assert.throws(() => parseRecoveryCode(bad), /Invalid|base64/i, bad);
  }
  const tamperedScalar = `${valid.slice(0, 4)}${valid[4] === "A" ? "B" : "A"}${valid.slice(5)}`;
  await assert.rejects(() => recoverOwnerCredentials(tamperedScalar, owner.publicKey));

  assert.throws(() => buildRecoveryCode(new Uint8Array(31), new Uint8Array(32)), /Invalid private scalar/);
  assert.throws(() => buildRecoveryCode(new Uint8Array(32), new Uint8Array(33)), /Invalid login key/);
});

test("base64url helpers are strict and canonical", () => {
  const bytes = Uint8Array.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  const encoded = encodeBase64Url(bytes);
  assert.deepEqual(decodeBase64UrlStrict(encoded), bytes);
  for (const bad of ["", "A", "AB=", "a+b", "a/b", "A".repeat(1) + "="]) {
    assert.throws(() => decodeBase64UrlStrict(bad), /Invalid base64url/, bad);
  }
  // Non-canonical trailing bits: "AB" has the same bytes as "AA" but is not canonical.
  assert.throws(() => decodeBase64UrlStrict("AB"), /Invalid base64url|Invalid base64/);
});
