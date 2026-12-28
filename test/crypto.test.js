import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_PLAINTEXT_BYTES,
  decryptWith,
  encryptFor,
  plaintextBucketFor,
} from "../src/lib/crypto.js";

// Node 22 exposes the same WebCrypto API (crypto.subtle, atob, btoa) as the browser.
async function makeOwner() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("base64");
  return { publicKey, privateKey: pair.privateKey };
}

function b64Length(value) {
  return Buffer.from(value, "base64").length;
}

test("round trip: encryptFor -> decryptWith returns the original text", async () => {
  const owner = await makeOwner();
  const text = "Hello from Gecret! This is an anonymous message.";
  const payload = await encryptFor(owner.publicKey, text);

  assert.deepEqual(Object.keys(payload).sort(), ["ciphertext", "ephemeral_pub", "iv"]);
  assert.equal(b64Length(payload.ephemeral_pub), 65, "raw uncompressed P-256 point");
  assert.equal(b64Length(payload.iv), 12, "AES-GCM nonce");
  assert.equal(b64Length(payload.ciphertext), 256 + 16, "256-byte padded bucket + 16-byte GCM tag");
  assert.equal(await decryptWith(owner.privateKey, payload), text);
});

test("round trip with a PKCS#8 private key (the format the owner device will hold)", async () => {
  const owner = await makeOwner();
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", owner.privateKey);
  const imported = await crypto.subtle.importKey(
    "pkcs8",
    pkcs8,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const payload = await encryptFor(owner.publicKey, "decrypted on another device");
  assert.equal(await decryptWith(imported, payload), "decrypted on another device");
});

test("every message uses a fresh ephemeral key and IV", async () => {
  const owner = await makeOwner();
  const first = await encryptFor(owner.publicKey, "same text");
  const second = await encryptFor(owner.publicKey, "same text");

  assert.notEqual(first.ephemeral_pub, second.ephemeral_pub);
  assert.notEqual(first.iv, second.iv);
  assert.notEqual(first.ciphertext, second.ciphertext);
  assert.equal(await decryptWith(owner.privateKey, first), "same text");
  assert.equal(await decryptWith(owner.privateKey, second), "same text");
});

test("wrong key fails", async () => {
  const owner = await makeOwner();
  const stranger = await makeOwner();
  const payload = await encryptFor(owner.publicKey, "for the owner only");

  await assert.rejects(() => decryptWith(stranger.privateKey, payload), /Decryption failed/);
});

test("tampered payloads fail", async () => {
  const owner = await makeOwner();
  const payload = await encryptFor(owner.publicKey, "integrity matters");
  const ciphertext = Buffer.from(payload.ciphertext, "base64");
  ciphertext[0] ^= 0x01;

  await assert.rejects(
    () => decryptWith(owner.privateKey, { ...payload, ciphertext: ciphertext.toString("base64") }),
    /Decryption failed/,
  );
  await assert.rejects(() => decryptWith(owner.privateKey, { ...payload, iv: "AAAAAAAAAAAAAAAA" }), /Decryption failed/);
  await assert.rejects(() => decryptWith(owner.privateKey, { ...payload, ephemeral_pub: "not base64" }));
});

test("padding hides length within a bucket", async () => {
  const owner = await makeOwner();
  const short = await encryptFor(owner.publicKey, "a");
  const longer = await encryptFor(owner.publicKey, "b".repeat(200));

  assert.equal(short.ciphertext.length, longer.ciphertext.length, "same base64 length");
  assert.equal(b64Length(short.ciphertext), b64Length(longer.ciphertext));
  assert.equal(b64Length(short.ciphertext), 256 + 16);
  assert.notEqual(short.ciphertext, longer.ciphertext);

  // Bucket boundaries: 2-byte length header counts toward the bucket.
  assert.equal(plaintextBucketFor(0), 256);
  assert.equal(plaintextBucketFor(254), 256);
  assert.equal(plaintextBucketFor(255), 512);
  assert.equal(plaintextBucketFor(510), 512);
  assert.equal(plaintextBucketFor(511), 1024);
  assert.equal(plaintextBucketFor(1022), 1024);
  assert.equal(plaintextBucketFor(1023), 2048);
  assert.equal(plaintextBucketFor(MAX_PLAINTEXT_BYTES), 2048);
  assert.equal(plaintextBucketFor(MAX_PLAINTEXT_BYTES + 1), 0);

  const at254 = await encryptFor(owner.publicKey, "x".repeat(254));
  const at255 = await encryptFor(owner.publicKey, "x".repeat(255));
  assert.equal(b64Length(at254.ciphertext), 256 + 16);
  assert.equal(b64Length(at255.ciphertext), 512 + 16);
  assert.equal(await decryptWith(owner.privateKey, at254), "x".repeat(254));
  assert.equal(await decryptWith(owner.privateKey, at255), "x".repeat(255));
});

test("Malayalam script, emojis and mixed Manglish survive the round trip", async () => {
  const owner = await makeOwner();
  const samples = [
    "നമസ്കാരം! സുഖമാണോ?",
    "🔥👋🏽✨ — emoji with skin tone and ZWJ sequences 👨‍👩‍👧‍👦",
    "Ente peru parayilla 😶‍🌫️ njan anonymous aanu",
    "mixed: Malayalam നമസ്കാരം + emoji 🎉 + English",
  ];
  for (const text of samples) {
    const payload = await encryptFor(owner.publicKey, text);
    // Even one emoji needs more than 0 bytes, so short mixed text lands in a bucket.
    assert.ok(payload.ciphertext.length > 0);
    assert.equal(await decryptWith(owner.privateKey, payload), text);
  }
});

test("plaintexts over the largest bucket are rejected", async () => {
  const owner = await makeOwner();

  const max = "a".repeat(MAX_PLAINTEXT_BYTES);
  const payload = await encryptFor(owner.publicKey, max);
  assert.equal(b64Length(payload.ciphertext), 2048 + 16);
  assert.equal(await decryptWith(owner.privateKey, payload), max);

  await assert.rejects(
    () => encryptFor(owner.publicKey, "a".repeat(MAX_PLAINTEXT_BYTES + 1)),
    (error) => error.code === "MESSAGE_TOO_LONG",
  );
});

test("empty plaintext still round-trips (UI blocks it separately)", async () => {
  const owner = await makeOwner();
  const payload = await encryptFor(owner.publicKey, "");
  assert.equal(b64Length(payload.ciphertext), 256 + 16);
  assert.equal(await decryptWith(owner.privateKey, payload), "");
});
