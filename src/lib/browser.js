/**
 * Detect common in-app browsers (Instagram, Facebook, etc.) where storage may be
 * cleared or not carried over to the standalone browser.
 */
const IN_APP_BROWSER_RE =
  /FBAN|FBAV|FB_IAB|FBIOS|Instagram|Messenger|Line\/|WhatsApp|Telegram|TikTok|musical_ly|Snapchat|MicroMessenger|LinkedInApp|Twitter|; wv\)/i;

export function isInAppBrowser(userAgent) {
  if (typeof userAgent !== "string") return false;
  return IN_APP_BROWSER_RE.test(userAgent);
}
