// Public build-time configuration (Vite). Never put secrets in VITE_* variables.

const env = import.meta.env ?? {};

export const TURNSTILE_SITE_KEY = (env.VITE_TURNSTILE_SITEKEY || "").trim();
export const VAPID_PUBLIC_KEY = (env.VITE_VAPID_PUBLIC_KEY || "").trim();

// Returns the configured G-Chat URL with ?ref=gecret appended, or null when not configured.
export function gchatInviteUrl() {
  const raw = (env.VITE_GCHAT_URL || "").trim();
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
