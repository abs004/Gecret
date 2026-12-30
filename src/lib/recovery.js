/**
 * Owner key generation and client-only recovery codes (WebCrypto only).
 *
 * Recovery code format (v1):
 *   gr1.<base64url(private scalar d (32 bytes) || login key raw bytes (32 bytes))>
 *
 * The code is generated, displayed and parsed only in the browser. It is never sent
 * to or stored on the server. The private key stored in IndexedDB is always imported
 * as a NON-extractable CryptoKey; the extractable keypair used to export `d` is dropped
 * immediately after the recovery code is built.
 */

import { decodeBase64Strict, privateKeyMatchesPublicKey } from "./ownerKey.js";

const ECDH_PARAMS = { name: "ECDH", namedCurve: "P-256" };
const RECOVERY_PREFIX = "gr1.";
const PRIVATE_SCALAR_BYTES = 32;
const LOGIN_KEY_BYTES = 32;
const RECOVERY_BYTES = PRIVATE_SCALAR_BYTES + LOGIN_KEY_BYTES;

function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function encodeBase64Url(bytes) {
  return bytesToBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function decodeBase64UrlStrict(value) {
  if (typeof value !== "string" || value.length === 0 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("Invalid base64url value");
  }
  if (value.length % 4 === 1) throw new Error("Invalid base64url value");
  const padded =
    value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const bytes = decodeBase64Strict(padded);
  if (encodeBase64Url(bytes) !== value) throw new Error("Invalid base64url value");
  return bytes;
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function buildRecoveryCode(scalarBytes, loginKeyRaw) {
  if (!(scalarBytes instanceof Uint8Array) || scalarBytes.length !== PRIVATE_SCALAR_BYTES) {
    throw new Error("Invalid private scalar");
  }
  if (!(loginKeyRaw instanceof Uint8Array) || loginKeyRaw.length !== LOGIN_KEY_BYTES) {
    throw new Error("Invalid login key");
  }
  const combined = new Uint8Array(RECOVERY_BYTES);
  combined.set(scalarBytes, 0);
  combined.set(loginKeyRaw, PRIVATE_SCALAR_BYTES);
  return `${RECOVERY_PREFIX}${encodeBase64Url(combined)}`;
}

export function parseRecoveryCode(value) {
  if (typeof value !== "string") throw new Error("Invalid recovery code");
  const compact = value.replace(/\s+/g, "");
  if (!compact.startsWith(RECOVERY_PREFIX)) throw new Error("Invalid recovery code");
  const bytes = decodeBase64UrlStrict(compact.slice(RECOVERY_PREFIX.length));
  if (bytes.length !== RECOVERY_BYTES) throw new Error("Invalid recovery code");
  const scalarBytes = bytes.slice(0, PRIVATE_SCALAR_BYTES);
  const loginKeyRaw = bytes.slice(PRIVATE_SCALAR_BYTES);
  return { scalarBytes, loginKeyRaw, loginKey: encodeBase64Url(loginKeyRaw) };
}

async function importPrivateKeyJwk(scalarBytes, publicBytes) {
  const jwk = {
    kty: "EC",
    crv: "P-256",
    x: encodeBase64Url(publicBytes.subarray(1, 33)),
    y: encodeBase64Url(publicBytes.subarray(33, 65)),
    d: encodeBase64Url(scalarBytes),
  };
  return crypto.subtle.importKey("jwk", jwk, ECDH_PARAMS, false, ["deriveBits"]);
}

/**
 * Generate a fresh owner keypair, login key and recovery code in the browser.
 * Returns only the non-extractable private key; never sends or stores anything here.
 */
export async function generateOwnerCredentials() {
  const pair = await crypto.subtle.generateKey(ECDH_PARAMS, true, ["deriveBits"]);
  let scalarBytes = null;
  let loginKeyRaw = null;
  try {
    const publicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    if (publicBytes.length !== 65 || publicBytes[0] !== 0x04) {
      throw new Error("Unexpected public key format");
    }
    const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    if (!jwk || typeof jwk.d !== "string") throw new Error("Missing private scalar");
    scalarBytes = decodeBase64UrlStrict(jwk.d);
    if (scalarBytes.length !== PRIVATE_SCALAR_BYTES) throw new Error("Unexpected private key size");

    loginKeyRaw = crypto.getRandomValues(new Uint8Array(LOGIN_KEY_BYTES));
    const loginKey = encodeBase64Url(loginKeyRaw);
    const loginKeyHash = await sha256Hex(loginKey);
    const recoveryCode = buildRecoveryCode(scalarBytes, loginKeyRaw);
    const privateKey = await importPrivateKeyJwk(scalarBytes, publicBytes);
    return {
      privateKey,
      publicKey: bytesToBase64(publicBytes),
      loginKey,
      loginKeyHash,
      recoveryCode,
    };
  } finally {
    if (scalarBytes) scalarBytes.fill(0);
    if (loginKeyRaw) loginKeyRaw.fill(0);
  }
}

/**
 * Rebuild the non-extractable private key and login key from a gr1 recovery code,
 * and verify that the private key matches the owner's public key.
 */
export async function recoverOwnerCredentials(recoveryCode, publicKeyB64) {
  const parsed = parseRecoveryCode(recoveryCode);
  try {
    const publicBytes = decodeBase64Strict(publicKeyB64);
    if (publicBytes.length !== 65 || publicBytes[0] !== 0x04) {
      throw new Error("Invalid owner public key");
    }
    const privateKey = await importPrivateKeyJwk(parsed.scalarBytes, publicBytes);
    const matches = await privateKeyMatchesPublicKey(privateKey, publicKeyB64);
    if (!matches) throw new Error("Recovery code does not match this owner");
    return { privateKey, loginKey: parsed.loginKey };
  } finally {
    parsed.scalarBytes.fill(0);
    parsed.loginKeyRaw.fill(0);
  }
}
