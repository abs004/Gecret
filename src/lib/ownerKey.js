/**
 * Owner private-key helpers (WebCrypto only).
 *
 * The PKCS#8 private key is imported as a NON-extractable CryptoKey (extractable = false)
 * and is never sent to the server. To verify it matches the owner's public key without
 * exporting anything, derive the same ECDH shared secret from both sides:
 *   ECDH(ephemeral private, owner public) === ECDH(owner private, ephemeral public)
 */

const ECDH_PARAMS = { name: "ECDH", namedCurve: "P-256" };

// Strict base64 (standard alphabet, canonical padding). Whitespace/newlines from pasted
// keys are ignored. Throws on anything else.
export function decodeBase64Strict(value) {
  if (typeof value !== "string") throw new Error("Invalid base64 value");
  const compact = value.replace(/\s+/g, "");
  if (compact.length === 0 || compact.length % 4 !== 0) throw new Error("Invalid base64 value");
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(compact)) {
    throw new Error("Invalid base64 value");
  }
  const binary = atob(compact);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  if (btoa(binary) !== compact) throw new Error("Invalid base64 value");
  return bytes;
}

/**
 * Import a PKCS#8 base64 ECDH P-256 private key as a non-extractable CryptoKey.
 * @param {string} pkcs8Base64
 * @returns {Promise<CryptoKey>}
 */
export async function importOwnerPrivateKey(pkcs8Base64) {
  const bytes = decodeBase64Strict(pkcs8Base64);
  return crypto.subtle.importKey("pkcs8", bytes, ECDH_PARAMS, false, ["deriveBits"]);
}

/**
 * Check whether the non-extractable private key belongs to the owner's raw public key.
 * @param {CryptoKey} ownerPrivateKey
 * @param {string} ownerPublicKeyB64 raw uncompressed P-256 point, base64 (65 bytes)
 * @returns {Promise<boolean>}
 */
export async function privateKeyMatchesPublicKey(ownerPrivateKey, ownerPublicKeyB64) {
  if (!ownerPrivateKey || ownerPrivateKey.type !== "private") {
    throw new TypeError("A private key is required");
  }
  const publicBytes = decodeBase64Strict(ownerPublicKeyB64);
  if (publicBytes.length !== 65 || publicBytes[0] !== 0x04) {
    throw new Error("Invalid owner public key");
  }
  const ownerPublicKey = await crypto.subtle.importKey("raw", publicBytes, ECDH_PARAMS, false, []);
  const ephemeral = await crypto.subtle.generateKey(ECDH_PARAMS, false, ["deriveBits"]);

  const sharedWithOwnerPublic = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: ownerPublicKey }, ephemeral.privateKey, 256),
  );
  const sharedWithOwnerPrivate = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: ephemeral.publicKey }, ownerPrivateKey, 256),
  );

  let diff = 0;
  for (let i = 0; i < sharedWithOwnerPublic.length; i += 1) {
    diff |= sharedWithOwnerPublic[i] ^ sharedWithOwnerPrivate[i];
  }
  return diff === 0;
}
