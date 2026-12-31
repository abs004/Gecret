import { isInAppBrowser } from "./browser.js";

export { isInAppBrowser };

export function isStandalone(env = globalThis) {
  const navigator = env?.navigator;
  if (navigator && navigator.standalone === true) return true;
  const matchMedia = env?.matchMedia;
  if (typeof matchMedia === "function") {
    try {
      if (matchMedia.call(env, "(display-mode: standalone)").matches) return true;
    } catch {
      // ignore
    }
  }
  return false;
}

export function isIos(env = globalThis) {
  const navigator = env?.navigator;
  const userAgent = typeof navigator?.userAgent === "string" ? navigator.userAgent : "";
  const platform = navigator?.platform;
  const touchPoints = typeof navigator?.maxTouchPoints === "number" ? navigator.maxTouchPoints : 0;
  return /iPad|iPhone|iPod/i.test(userAgent) || (platform === "MacIntel" && touchPoints > 1);
}

export function isAndroid(env = globalThis) {
  const userAgent = typeof env?.navigator?.userAgent === "string" ? env.navigator.userAgent : "";
  return /Android/i.test(userAgent);
}

/**
 * Decide what the settings-menu "Install app" panel should show.
 * Modes: installed | prompt | in-app | ios | manual.
 */
export function getInstallGuidance({
  standalone = false,
  inAppBrowser = false,
  ios = false,
  android = false,
  canPrompt = false,
} = {}) {
  if (standalone) {
    return { mode: "installed", title: "App installed", summary: "", steps: [], openInChrome: false };
  }
  if (inAppBrowser) {
    const target = ios ? "Safari" : "Chrome";
    const steps = ios
      ? [
          "Tap the menu button in this app's browser.",
          "Choose Open in Safari.",
          "In Safari, tap Share, then Add to Home Screen.",
        ]
      : [
          "Tap the menu button in this app's browser.",
          "Choose Open in Chrome (or Open in browser).",
          "In Chrome, open the inbox menu and choose Install app.",
        ];
    return {
      mode: "in-app",
      title: `Open in ${target}`,
      summary: `This in-app browser can't add Gecret to your home screen. Open this page in ${target} first.`,
      steps,
      openInChrome: !ios && android,
    };
  }
  if (canPrompt) {
    return {
      mode: "prompt",
      title: "Install app",
      summary: "Add Gecret to your home screen for quick access to your inbox.",
      steps: [],
      openInChrome: false,
    };
  }
  if (ios) {
    return {
      mode: "ios",
      title: "Add to Home Screen",
      summary: "Install Gecret from Safari so it opens like an app.",
      steps: [
        "Tap the Share button in Safari.",
        "Scroll down and tap Add to Home Screen.",
        "Tap Add.",
      ],
      openInChrome: false,
    };
  }
  return {
    mode: "manual",
    title: "Install app",
    summary: "Use your browser menu to install Gecret or add it to your home screen.",
    steps: [
      "Open your browser menu.",
      "Choose Install app, Add to Home Screen or Install Gecret.",
      "Confirm the install.",
    ],
    openInChrome: false,
  };
}

export function buildChromeIntentUrl(href) {
  try {
    const url = new URL(href);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const scheme = url.protocol.slice(0, -1);
    return `intent://${url.host}${url.pathname}${url.search}#Intent;scheme=${scheme};package=com.android.chrome;end`;
  } catch {
    return null;
  }
}

/**
 * Decide which install affordances to show:
 * - prompt: one-tap native dialog, no instructions.
 * - ios / in-app / manual: instructions only.
 * - installed: everything hidden.
 */
export function getInstallUi(options = {}) {
  const guidance = getInstallGuidance(options);
  const directPrompt = guidance.mode === "prompt";
  const showInstructions =
    guidance.mode === "ios" || guidance.mode === "in-app" || guidance.mode === "manual";
  return {
    guidance,
    directPrompt,
    showTopButton: directPrompt,
    showMenuInstall: guidance.mode !== "installed",
    showInstructions,
  };
}
