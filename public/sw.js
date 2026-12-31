/**
 * Gecret owner-inbox service worker.
 *
 * Hand-written, no build step and no dependencies. Registered from /inbox with
 * scope /inbox, so send pages (/to/<handle>), /setup and /recover are never
 * controlled by it.
 *
 * Cache policy:
 * - Caches only the app shell, self-hosted fonts, icons and hashed/static assets.
 * - Never caches /api responses, requests with an Authorization header, /setup
 *   links or Cloudflare Turnstile (cross-origin) requests.
 * - Inbox navigations are network-first; when offline they fall back to
 *   /offline.html ("Messages need a connection").
 * - A new worker never calls skipWaiting() on its own. The page shows an
 *   "Update available" notice and only activates the waiting worker when the
 *   owner chooses to update. Activation removes every older cache.
 */

const CACHE_PREFIX = "gecret-inbox-";
const CACHE_NAME = `${CACHE_PREFIX}v1`;
const INDEX_URL = "/index.html";
const OFFLINE_URL = "/offline.html";

// Stable public files. Hashed Vite chunks under /assets/ are cached at runtime.
const PRECACHE_URLS = [
  INDEX_URL,
  OFFLINE_URL,
  "/offline.css",
  "/site.webmanifest",
  "/assets/gecret-logo-256.webp",
  "/assets/android-chrome-192x192.png",
  "/assets/android-chrome-512x512.png",
  "/assets/android-chrome-maskable-512x512.png",
  "/assets/apple-touch-icon.png",
  "/assets/favicon-32x32.png",
  "/assets/favicon-16x16.png",
  "/fonts/fredoka-latin-400.woff2",
  "/fonts/baloo-chettan-2-malayalam-400.woff2",
  "/fonts/poppins-latin-600.woff2",
];

const FALLBACK_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline · Gecret</title><link rel="stylesheet" href="/offline.css"></head><body><main class="page"><section class="card"><h1 class="title">You\'re offline</h1><p class="body">Messages need a connection. Connect to the internet, then try again.</p><a class="btn" href="/inbox">Try again</a></section></main></body></html>';

function isSameOrigin(url) {
  return url.origin === self.location.origin;
}

function isApiPath(pathname) {
  return pathname === "/api" || pathname.startsWith("/api/");
}

function isSetupPath(pathname) {
  return pathname === "/setup" || pathname.startsWith("/setup/") || pathname === "/setup.html";
}

function isInboxPath(pathname) {
  return pathname === "/inbox" || pathname.startsWith("/inbox/");
}

function isTurnstileUrl(url) {
  return (
    url.hostname === "challenges.cloudflare.com" ||
    url.hostname.endsWith(".challenges.cloudflare.com") ||
    url.pathname.toLowerCase().includes("turnstile")
  );
}

function hasAuthorization(request) {
  return request.headers.has("authorization");
}

function isCacheableAssetPath(pathname) {
  return (
    pathname === INDEX_URL ||
    pathname === OFFLINE_URL ||
    pathname === "/offline.css" ||
    pathname === "/site.webmanifest" ||
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/fonts/")
  );
}

function isCacheableRequest(request) {
  if (request.method !== "GET") return false;
  if (hasAuthorization(request)) return false;
  if (request.headers.has("range")) return false;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  if (!isSameOrigin(url)) return false;
  if (isApiPath(url.pathname)) return false;
  if (isSetupPath(url.pathname)) return false;
  if (isTurnstileUrl(url)) return false;
  return true;
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok) {
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(request, response.clone());
    } catch {
      // Storage full or blocked: still return the network response.
    }
  }
  return response;
}

async function offlineFallback() {
  const offline = await caches.match(OFFLINE_URL);
  if (offline) return offline;
  return new Response(FALLBACK_HTML, {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

async function handleInboxNavigation(request) {
  let response;
  try {
    response = await fetch(request);
  } catch {
    return offlineFallback();
  }
  if (response && response.ok) {
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(INDEX_URL, response.clone());
    } catch {
      // Best-effort shell refresh.
    }
    return response;
  }
  if (!response || response.status === 502 || response.status === 503 || response.status === 504) {
    return offlineFallback();
  }
  return response;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)),
  );
  // Deliberately no skipWaiting(): a waiting update is applied by the page's
  // "Update available" action.
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

// Web Push notifications always say only "New anonymous message" and open /inbox.
// The title is fixed here and any push payload is ignored, so no message text,
// sender data or time can ever appear in a notification.
self.addEventListener("push", (event) => {
  event.waitUntil(
    self.registration.showNotification("New anonymous message", {
      icon: "/assets/android-chrome-192x192.png",
      badge: "/assets/favicon-32x32.png",
      data: { url: "/inbox" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL("/inbox", self.location.origin).href;
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clients) {
        let url;
        try {
          url = new URL(client.url);
        } catch {
          continue;
        }
        if (url.origin === self.location.origin && isInboxPath(url.pathname)) {
          if (typeof client.focus === "function") await client.focus();
          return;
        }
      }
      if (typeof self.clients.openWindow === "function") {
        await self.clients.openWindow(target);
      }
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (!isCacheableRequest(request)) {
    // /api, /setup, Authorization headers, Turnstile and cross-origin requests
    // are left completely alone (never intercepted, never cached).
    return;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (request.mode === "navigate") {
    if (!isInboxPath(url.pathname)) return;
    event.respondWith(handleInboxNavigation(request));
    return;
  }

  if (isCacheableAssetPath(url.pathname)) {
    event.respondWith(cacheFirst(request));
  }
});
