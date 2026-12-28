// Public build-time configuration (Vite). Never put secrets in VITE_* variables.

export const TURNSTILE_SITE_KEY = (import.meta.env.VITE_TURNSTILE_SITEKEY || "").trim();

// Returns the configured G-Chat URL with ?ref=gecret appended, or null when not configured.
export function gchatInviteUrl() {
  const raw = (import.meta.env.VITE_GCHAT_URL || "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    url.searchParams.set("ref", "gecret");
    return url.toString();
  } catch {
    return null;
  }
}
