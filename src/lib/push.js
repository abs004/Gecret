/**
 * Web Push helpers for the owner inbox.
 *
 * - Never requests notification permission on page load; only subscribeToPush()
 *   asks, and it is called from the settings toggle tap.
 * - Uses the already-registered /inbox service worker (scope /inbox) and the
 *   standard PushManager subscription flow with the app's VAPID public key.
 * - The subscribe/unsubscribe APIs are authenticated with the owner login key in the
 *   Authorization header; only the push endpoint and browser keys are sent.
 */
import { VAPID_PUBLIC_KEY } from "../config.js";
import { ownerAuthHeaders } from "./ownerApi.js";

export const PUSH_SUBSCRIPTION_NOTICE =
  "Enabling notifications stores this device's push subscription with your inbox.";

export function urlBase64ToUint8Array(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new TypeError("Invalid base64url value");
  }
  const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = padded.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function isPushConfigured(vapidPublicKey = VAPID_PUBLIC_KEY) {
  try {
    const key = urlBase64ToUint8Array((vapidPublicKey || "").trim());
    return key.length === 65 && key[0] === 0x04;
  } catch {
    return false;
  }
}

export function isPushSupported(env = globalThis) {
  const navigator = env?.navigator;
  if (!navigator) return false;
  if (env.isSecureContext === false) return false;
  if (typeof env.Notification === "undefined") return false;
  if (typeof env.PushManager === "undefined") return false;
  return Boolean(
    navigator.serviceWorker &&
      typeof navigator.serviceWorker.getRegistration === "function",
  );
}

export function getNotificationPermission(env = globalThis) {
  if (typeof env?.Notification === "undefined") return "unsupported";
  const permission = env.Notification.permission;
  if (permission === "granted" || permission === "denied") return permission;
  return "default";
}

/**
 * Decide whether the Enable notifications toggle can subscribe and what to tell the
 * owner when it cannot. Handles in-app browsers, unsupported browsers, missing public
 * key, iOS needing the installed app, and denied permission.
 */
export function getPushGuidance({
  supported = false,
  permission = "unsupported",
  inAppBrowser = false,
  ios = false,
  standalone = false,
  configured = false,
  subscribed = false,
} = {}) {
  if (inAppBrowser) {
    return {
      mode: "in-app",
      canSubscribe: false,
      message: "Notifications aren't available in in-app browsers. Open Gecret in Chrome or Safari.",
    };
  }
  if (ios && !standalone) {
    return {
      mode: "ios-install",
      canSubscribe: false,
      message:
        "On iPhone and iPad, notifications need the installed app. Tap Share, choose Add to Home Screen, then open Gecret from your home screen.",
    };
  }
  if (!supported) {
    return {
      mode: "unsupported",
      canSubscribe: false,
      message: "This browser doesn't support notifications.",
    };
  }
  if (!configured) {
    return {
      mode: "unavailable",
      canSubscribe: false,
      message: "Notifications aren't configured right now.",
    };
  }
  if (permission === "denied") {
    return {
      mode: "denied",
      canSubscribe: false,
      message: "Notifications are blocked. Allow them for Gecret in your browser settings.",
    };
  }
  if (subscribed) {
    return {
      mode: "enabled",
      canSubscribe: true,
      message: "Notifications are on for this device.",
    };
  }
  return { mode: "available", canSubscribe: true, message: "" };
}

function withTimeout(promise, ms = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function sameBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

async function findRegistration(env) {
  const sw = env?.navigator?.serviceWorker;
  if (!sw || typeof sw.getRegistration !== "function") return null;
  try {
    return (await sw.getRegistration("/inbox")) || null;
  } catch {
    return null;
  }
}

async function findRegistrationForSubscribe(env) {
  const existing = await findRegistration(env);
  if (existing) return existing;
  const sw = env?.navigator?.serviceWorker;
  if (!sw || !sw.ready) return null;
  try {
    return await withTimeout(sw.ready);
  } catch {
    return null;
  }
}

export async function getExistingPushSubscription(env = globalThis) {
  if (!isPushSupported(env)) return null;
  const registration = await findRegistration(env);
  if (!registration?.pushManager || typeof registration.pushManager.getSubscription !== "function") {
    return null;
  }
  try {
    return (await registration.pushManager.getSubscription()) || null;
  } catch {
    return null;
  }
}

function fetchImpl(env) {
  if (typeof env?.fetch === "function") return env.fetch.bind(env);
  return fetch;
}

function requestSignal(env) {
  const TimeoutSignal = env?.AbortSignal?.timeout ? env.AbortSignal : globalThis.AbortSignal;
  if (TimeoutSignal && typeof TimeoutSignal.timeout === "function") {
    try {
      return TimeoutSignal.timeout(10000);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Ask for permission (only when called), create/reuse the browser subscription and
 * register it with the authenticated Worker API.
 */
export async function subscribeToPush({
  handle,
  loginKey,
  env = globalThis,
  vapidPublicKey = VAPID_PUBLIC_KEY,
}) {
  if (!isPushSupported(env)) return { ok: false, reason: "unsupported" };
  if (!isPushConfigured(vapidPublicKey)) return { ok: false, reason: "unavailable" };

  let permission = env.Notification.permission;
  if (permission === "denied") return { ok: false, reason: "denied" };
  if (permission === "default") {
    try {
      permission = await env.Notification.requestPermission();
    } catch {
      permission = env.Notification.permission;
    }
  }
  if (permission === "denied") return { ok: false, reason: "denied" };
  if (permission !== "granted") return { ok: false, reason: "not-granted" };

  const registration = await findRegistrationForSubscribe(env);
  if (!registration?.pushManager) return { ok: false, reason: "unsupported" };

  const applicationServerKey = urlBase64ToUint8Array(vapidPublicKey.trim());
  let subscription;
  try {
    subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      const existingKey = subscription.options?.applicationServerKey;
      if (
        existingKey &&
        !sameBytes(new Uint8Array(existingKey), applicationServerKey)
      ) {
        await subscription.unsubscribe();
        subscription = null;
      }
    }
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      });
    }
  } catch {
    return { ok: false, reason: "subscribe-failed" };
  }

  const data = subscription.toJSON ? subscription.toJSON() : null;
  const endpoint = data?.endpoint || subscription.endpoint;
  const p256dh = data?.keys?.p256dh;
  const auth = data?.keys?.auth;
  if (typeof endpoint !== "string" || typeof p256dh !== "string" || typeof auth !== "string") {
    try {
      await subscription.unsubscribe();
    } catch {
      // Best effort.
    }
    return { ok: false, reason: "subscribe-failed" };
  }

  try {
    const response = await fetchImpl(env)("/api/push/subscribe", {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      headers: {
        ...ownerAuthHeaders(handle, loginKey),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ endpoint, keys: { p256dh, auth } }),
      signal: requestSignal(env),
    });
    if (response.status === 401) {
      try {
        await subscription.unsubscribe();
      } catch {
        // Best effort.
      }
      return { ok: false, reason: "unauthorized" };
    }
    if (!response.ok) {
      try {
        await subscription.unsubscribe();
      } catch {
        // Best effort.
      }
      return { ok: false, reason: "server" };
    }
    return { ok: true, subscription };
  } catch {
    try {
      await subscription.unsubscribe();
    } catch {
      // Best effort.
    }
    return { ok: false, reason: "network" };
  }
}

export async function unsubscribeFromPush({
  handle,
  loginKey,
  env = globalThis,
  server = true,
}) {
  const subscription = await getExistingPushSubscription(env);
  if (!subscription) return { ok: true };
  if (server && handle && loginKey) {
    try {
      await fetchImpl(env)("/api/push/unsubscribe", {
        method: "POST",
        credentials: "omit",
        cache: "no-store",
        headers: {
          ...ownerAuthHeaders(handle, loginKey),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ endpoint: subscription.endpoint }),
        signal: requestSignal(env),
      });
    } catch {
      // Local unsubscribe below still prevents this device from receiving pushes.
    }
  }
  try {
    await subscription.unsubscribe();
  } catch {
    // Best effort.
  }
  return { ok: true };
}

export async function removeLocalPushSubscription(env = globalThis) {
  const subscription = await getExistingPushSubscription(env);
  if (!subscription) return;
  try {
    await subscription.unsubscribe();
  } catch {
    // Best effort.
  }
}
