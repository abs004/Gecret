/**
 * Gecret message encryption (sender side). WebCrypto only — no custom primitives.
 *
 * Wire format (v1):
 *   ephemeral_pub : base64 of the ephemeral public key, raw uncompressed P-256 point (65 bytes)
 *   iv            : base64 of the random 12-byte AES-GCM nonce
 *   ciphertext    : base64 of AES-GCM(padded plaintext); length = bucket + 16 (tag)
 *
 * Key schedule:
 *   shared = ECDH(ephemeral private key, owner public key)            -> 256-bit secret
 *   aesKey = HKDF-SHA256(ikm = shared, salt = ephemeral_pub raw bytes,
 *                        info = "gecret:v1", length = 256)             -> AES-GCM-256 key
 *   ciphertext = AES-GCM(aesKey, iv, padded plaintext, tagLength = 128)
 *
 * Padding:
 *   padded = uint16_be(plaintext_byte_length) || UTF-8 plaintext || zero bytes
 *   padded to the smallest bucket in [256, 512, 1024, 2048] bytes that fits.
 *   Every message in a bucket encrypts to the same ciphertext length, so the
 *   ciphertext reveals only which size bucket was used, not the exact length.
 *
 * The ephemeral key is fresh for every message, so encrypting the same text twice
 * yields different ephemeral_pub, iv and ciphertext.
 */

const ECDH_PARAMS = { name: "ECDH", namedCurve: "P-256" };
const HKDF_INFO = new TextEncoder().encode("gecret:v1");
const PLAINTEXT_BUCKETS = [256, 512, 1024, 2048];
const PADDING_HEADER_BYTES = 2; // uint16 big-endian plaintext length
const GCM_TAG_BYTES = 16;
const IV_BYTES = 12;

export const MAX_PLAINTEXT_BYTES = 2048 - PADDING_HEADER_BYTES;

function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(value) {
  if (typeof value !== "string" || value.length === 0) throw new Error("Invalid base64 value");
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Smallest bucket that fits the plaintext plus its 2-byte length header, or 0 if none.
export function plaintextBucketFor(byteLength) {
  for (const bucket of PLAINTEXT_BUCKETS) {
    if (byteLength + PADDING_HEADER_BYTES <= bucket) return bucket;
  }
  return 0;
}

// HKDF-SHA256(ikm = ECDH shared secret, salt = ephemeral public key, info = "gecret:v1")
async function deriveAesKey(sharedBits, ephemeralPubRaw) {
  const hkdfKey = await crypto.subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: ephemeralPubRaw, info: HKDF_INFO },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/**
 * Encrypt `plaintext` for an owner's raw ECDH P-256 public key (base64).
 * @param {string} ownerPublicKeyB64
 * @param {string} plaintext
 * @returns {Promise<{ephemeral_pub: string, iv: string, ciphertext: string}>}
 */
export async function encryptFor(ownerPublicKeyB64, plaintext) {
  if (typeof plaintext !== "string") throw new TypeError("Plaintext must be a string");
  const ownerPubRaw = base64ToBytes(ownerPublicKeyB64);
  if (ownerPubRaw.length !== 65 || ownerPubRaw[0] !== 0x04) throw new Error("Invalid owner public key");

  const plainBytes = new TextEncoder().encode(plaintext);
  const bucket = plaintextBucketFor(plainBytes.length);
  if (!bucket) {
    const error = new RangeError("Message is too long to encrypt");
    error.code = "MESSAGE_TOO_LONG";
    throw error;
  }

  const ownerPublicKey = await crypto.subtle.importKey("raw", ownerPubRaw, ECDH_PARAMS, false, []);
  const ephemeral = await crypto.subtle.generateKey(ECDH_PARAMS, true, ["deriveBits"]);
  const ephemeralPubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));

  const sharedBits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: ownerPublicKey },
    ephemeral.privateKey,
    256,
  );
  const aesKey = await deriveAesKey(sharedBits, ephemeralPubRaw);

  // Padded plaintext: 2-byte big-endian length || UTF-8 bytes || zero fill.
  const padded = new Uint8Array(bucket);
  new DataView(padded.buffer).setUint16(0, plainBytes.length, false);
  padded.set(plainBytes, PADDING_HEADER_BYTES);

  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, tagLength: 128 }, aesKey, padded),
  );

  return {
    ephemeral_pub: bytesToBase64(ephemeralPubRaw),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(ciphertext),
  };
}

/**
 * Decrypt a payload produced by encryptFor, using the owner's ECDH P-256 private CryptoKey
 * (with "deriveBits" usage). Throws if the key is wrong or the payload was tampered with.
 * @param {CryptoKey} ownerPrivateKey
 * @param {{ephemeral_pub: string, iv: string, ciphertext: string}} payload
 * @returns {Promise<string>}
 */
export async function decryptWith(ownerPrivateKey, payload) {
  if (!ownerPrivateKey || ownerPrivateKey.type !== "private") throw new TypeError("A private key is required");
  if (!payload || typeof payload !== "object") throw new TypeError("Invalid payload");
  const { ephemeral_pub, iv, ciphertext } = payload;

  const ephemeralPubRaw = base64ToBytes(ephemeral_pub);
  if (ephemeralPubRaw.length !== 65 || ephemeralPubRaw[0] !== 0x04) throw new Error("Invalid payload");
  const ivBytes = base64ToBytes(iv);
  if (ivBytes.length !== IV_BYTES) throw new Error("Invalid payload");
  const ct = base64ToBytes(ciphertext);
  const bucket = ct.length - GCM_TAG_BYTES;
  if (!PLAINTEXT_BUCKETS.includes(bucket)) throw new Error("Invalid payload");

  const ephemeralPublicKey = await crypto.subtle.importKey("raw", ephemeralPubRaw, ECDH_PARAMS, false, []);
  const sharedBits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: ephemeralPublicKey },
    ownerPrivateKey,
    256,
  );
  const aesKey = await deriveAesKey(sharedBits, ephemeralPubRaw);

  // AES-GCM authentication fails (throws) on a wrong key or modified data.
  let padded;
  try {
    padded = new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv: ivBytes, tagLength: 128 }, aesKey, ct),
    );
  } catch {
    throw new Error("Decryption failed");
  }

  const length = new DataView(padded.buffer, padded.byteOffset, padded.byteLength).getUint16(0, false);
  if (length > padded.length - PADDING_HEADER_BYTES) throw new Error("Invalid padding");
  const plainBytes = padded.subarray(PADDING_HEADER_BYTES, PADDING_HEADER_BYTES + length);
  return new TextDecoder("utf-8", { fatal: true }).decode(plainBytes);
}
