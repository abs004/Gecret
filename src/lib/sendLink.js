/**
 * Build the public send link for an owner handle from the current page origin.
 */
export function buildSendLink(origin, handle) {
  const base = String(origin).replace(/\/+$/, "");
  return `${base}/to/${encodeURIComponent(handle)}`;
}
