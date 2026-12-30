import test from "node:test";
import assert from "node:assert/strict";
import {
  RATE_LIMITS,
  decodeBase64,
  parseSubmitPayload,
  retentionCutoffDay,
  utcDayString,
} from "../worker/index.js";

const b64 = (bytes) => Buffer.from(bytes).toString("base64");

function validPayload() {
  return {
    handle: "gectest",
    ephemeral_pub: b64([0x04, ...new Uint8Array(64).fill(7)]), // 65-byte uncompressed point
    iv: b64(new Uint8Array(12).fill(3)),
    ciphertext: b64(new Uint8Array(256 + 16).fill(9)),
    turnstileToken: "XXXX.DUMMY.TOKEN.XXXX",
  };
}

test("decodeBase64 accepts canonical base64 only", () => {
  assert.deepEqual(decodeBase64("AQID"), Uint8Array.from([1, 2, 3]));
  assert.equal(decodeBase64(""), null);
  assert.equal(decodeBase64("AQI"), null, "missing padding");
  assert.equal(decodeBase64("AQID===="), null, "bad padding");
  assert.equal(decodeBase64("AQ-D"), null, "url-safe alphabet is not accepted");
  assert.equal(decodeBase64("AB=="), null, "non-canonical trailing bits");
  assert.equal(decodeBase64("AQID\n"), null);
  assert.equal(decodeBase64(123), null);
});

test("parseSubmitPayload accepts a well-formed envelope", () => {
  const payload = validPayload();
  const parsed = parseSubmitPayload(payload);
  assert.deepEqual(parsed, {
    handle: payload.handle,
    ephemeral_pub: payload.ephemeral_pub,
    iv: payload.iv,
    ciphertext: payload.ciphertext,
  });
});

test("parseSubmitPayload accepts every padded ciphertext size", () => {
  for (const bucket of [256, 512, 1024, 2048]) {
    const payload = { ...validPayload(), ciphertext: b64(new Uint8Array(bucket + 16).fill(1)) };
    assert.ok(parseSubmitPayload(payload), `bucket ${bucket}`);
  }
});

test("parseSubmitPayload rejects malformed envelopes", () => {
  const wrongPrefix = new Uint8Array(65).fill(4);
  wrongPrefix[0] = 0x05;
  const cases = [
    ["not an object", "x"],
    ["null", null],
    ["array", []],
    ["uppercase handle", { ...validPayload(), handle: "GecTest" }],
    ["short handle", { ...validPayload(), handle: "ab" }],
    ["bad handle chars", { ...validPayload(), handle: "bad-handle" }],
    ["ephemeral_pub too short", { ...validPayload(), ephemeral_pub: b64(new Uint8Array(64).fill(4)) }],
    ["ephemeral_pub wrong prefix", { ...validPayload(), ephemeral_pub: b64(wrongPrefix) }],
    ["ephemeral_pub bad base64", { ...validPayload(), ephemeral_pub: "!!!!" }],
    ["iv too short", { ...validPayload(), iv: b64(new Uint8Array(11)) }],
    ["iv too long", { ...validPayload(), iv: b64(new Uint8Array(16)) }],
    ["ciphertext below smallest bucket", { ...validPayload(), ciphertext: b64(new Uint8Array(270)) }],
    ["ciphertext not a bucket size", { ...validPayload(), ciphertext: b64(new Uint8Array(300)) }],
    ["ciphertext missing base64", { ...validPayload(), ciphertext: undefined }],
  ];
  for (const [label, payload] of cases) {
    assert.equal(parseSubmitPayload(payload), null, label);
  }
});

test("rate limits are centralized and frozen", () => {
  assert.deepEqual(RATE_LIMITS, {
    perSenderPerDay: 30,
    perOwnerPerHour: 200,
    failedLoginsPerHour: 10,
  });
  assert.ok(Object.isFrozen(RATE_LIMITS));
});

test("day helpers use UTC and keep 30 days of history", () => {
  const now = Date.UTC(2026, 11, 27, 22, 15, 0); // 2026-12-27T22:15:00Z
  assert.equal(utcDayString(now), "2026-12-27");
  assert.equal(utcDayString(Date.UTC(2026, 11, 27, 23, 59, 59)), "2026-12-27");
  assert.equal(utcDayString(Date.UTC(2026, 11, 28, 0, 0, 0)), "2026-12-28");

  assert.equal(retentionCutoffDay(now), "2026-11-27");
  assert.equal(retentionCutoffDay(Date.UTC(2026, 0, 31, 12, 0, 0)), "2026-01-01");
  assert.equal(retentionCutoffDay(Date.UTC(2026, 2, 1, 12, 0, 0)), "2026-01-30");
});
