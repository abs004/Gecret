import test from "node:test";
import assert from "node:assert/strict";
import { importOwnerPrivateKey, privateKeyMatchesPublicKey } from "../src/lib/ownerKey.js";

async function makeOwner() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64");
  const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
  return { publicKey, pkcs8 };
}

test("importOwnerPrivateKey produces a non-extractable ECDH key and tolerates pasted whitespace", async () => {
  const owner = await makeOwner();
  const wrapped = `${owner.pkcs8.slice(0, 40)}\n  ${owner.pkcs8.slice(40)}\n`;
  const imported = await importOwnerPrivateKey(wrapped);
  assert.equal(imported.type, "private");
  assert.equal(imported.extractable, false, "private key must not be extractable");
  assert.equal(imported.algorithm.name, "ECDH");
  assert.equal(imported.algorithm.namedCurve, "P-256");
});

test("private key matches only its own owner public key", async () => {
  const owner = await makeOwner();
  const stranger = await makeOwner();
  const ownerPrivateKey = await importOwnerPrivateKey(owner.pkcs8);
  const strangerPrivateKey = await importOwnerPrivateKey(stranger.pkcs8);

  assert.equal(await privateKeyMatchesPublicKey(ownerPrivateKey, owner.publicKey), true);
  assert.equal(await privateKeyMatchesPublicKey(ownerPrivateKey, stranger.publicKey), false);
  assert.equal(await privateKeyMatchesPublicKey(strangerPrivateKey, owner.publicKey), false);
});

test("invalid private key input is rejected", async () => {
  for (const bad of ["", "not base64!", "AAAA", "AQI"]) {
    await assert.rejects(() => importOwnerPrivateKey(bad));
  }
  const owner = await makeOwner();
  await assert.rejects(
    () => importOwnerPrivateKey(Buffer.from("not a pkcs8 key").toString("base64")),
    /Invalid|key|Data/i,
  );
});
