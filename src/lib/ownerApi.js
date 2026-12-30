/** Shared owner API helpers. Credentials only ever go in the Authorization header. */

export function ownerAuthHeaders(handle, loginKey) {
  return {
    Accept: "application/json",
    Authorization: `Gecret ${handle}:${loginKey}`,
  };
}

/**
 * Probe whether a login key is active for a handle. Used after an ambiguous setup/reset
 * network failure to find out whether the server already applied the new credentials.
 */
export function checkLoginKey(handle, loginKey) {
  return fetch("/api/inbox?limit=1", {
    credentials: "omit",
    cache: "no-store",
    headers: ownerAuthHeaders(handle, loginKey),
  });
}
