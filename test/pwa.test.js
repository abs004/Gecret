import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import {
  buildChromeIntentUrl,
  getInstallGuidance,
  getInstallUi,
  isAndroid,
  isIos,
  isStandalone,
} from "../src/lib/pwa.js";
import {
  captureInstallPrompt,
  clearInstallPrompt,
  consumeInstallPrompt,
  getInstallPrompt,
  subscribeInstallPrompt,
} from "../src/lib/installPrompt.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = path.join(root, "public");
const ORIGIN = "https://gecret.gecapps.workers.dev";
const CACHE_NAME = "gecret-inbox-v1";

function pngSize(file) {
  const bytes = readFileSync(file);
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `${file} is a PNG`);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function makeCacheStorage(initial = {}) {
  const store = new Map();
  for (const [name, entries] of Object.entries(initial)) {
    const bucket = new Map();
    for (const [url, response] of Object.entries(entries)) {
      bucket.set(new URL(url, ORIGIN).href, response);
    }
    store.set(name, bucket);
  }
  const calls = { addAll: [], puts: [], deletes: [], matched: [] };

  function requestUrl(request) {
    return typeof request === "string" ? new URL(request, ORIGIN).href : request.url;
  }

  return {
    store,
    calls,
    async open(name) {
      if (!store.has(name)) store.set(name, new Map());
      const bucket = store.get(name);
      return {
        async addAll(urls) {
          calls.addAll.push({ name, urls: [...urls] });
          for (const url of urls) {
            bucket.set(requestUrl(url), new Response(`precached:${url}`, { status: 200 }));
          }
        },
        async put(request, response) {
          calls.puts.push({ name, url: requestUrl(request) });
          bucket.set(requestUrl(request), response);
        },
        async match(request) {
          const url = requestUrl(request);
          const response = bucket.get(url);
          if (response) {
            calls.matched.push({ name, url });
            return response.clone();
          }
          return undefined;
        },
      };
    },
    async keys() {
      return [...store.keys()];
    },
    async delete(name) {
      calls.deletes.push(name);
      return store.delete(name);
    },
    async match(request) {
      const url = requestUrl(request);
      for (const bucket of store.values()) {
        const response = bucket.get(url);
        if (response) return response.clone();
      }
      return undefined;
    },
  };
}

function makeRequest(pathname, { method = "GET", mode = "cors", headers = {}, url } = {}) {
  return {
    url: url || `${ORIGIN}${pathname}`,
    method,
    mode,
    headers: new Headers(headers),
  };
}

function makeEvent(extra = {}) {
  const waits = [];
  const event = {
    ...extra,
    responded: false,
    responsePromise: null,
    respondWith(promise) {
      event.responded = true;
      event.responsePromise = Promise.resolve(promise);
    },
    waitUntil(promise) {
      waits.push(Promise.resolve(promise));
    },
    async settle() {
      await Promise.all(waits);
      if (event.responsePromise) {
        event.response = await event.responsePromise;
      }
    },
  };
  return event;
}

function loadServiceWorker({
  caches = makeCacheStorage(),
  fetchImpl,
  windows = [],
} = {}) {
  const listeners = new Map();
  const flags = { skipWaiting: 0, claim: 0 };
  const fetches = [];
  const notifications = [];
  const focused = [];
  const opened = [];
  const clientWindows = windows.map((win) => ({
    url: win.url,
    async focus() {
      focused.push(win.url);
    },
  }));
  const self = {
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener(type, fn) {
      listeners.set(type, [...(listeners.get(type) || []), fn]);
    },
    skipWaiting() {
      flags.skipWaiting += 1;
      return Promise.resolve();
    },
    registration: {
      async showNotification(title, options) {
        notifications.push({ title, options });
      },
    },
    clients: {
      claim() {
        flags.claim += 1;
        return Promise.resolve();
      },
      async matchAll() {
        return clientWindows;
      },
      async openWindow(url) {
        opened.push(url);
      },
    },
  };
  const context = {
    self,
    caches,
    fetch: async (request) => {
      fetches.push(typeof request === "string" ? request : request.url);
      if (fetchImpl) return fetchImpl(request);
      throw new TypeError("offline");
    },
    URL,
    Response,
    Headers,
  };
  vm.runInNewContext(readFileSync(path.join(publicDir, "sw.js"), "utf8"), context, {
    filename: "public/sw.js",
  });
  return {
    flags,
    caches,
    fetches,
    notifications,
    focused,
    opened,
    async dispatch(type, event) {
      for (const fn of listeners.get(type) || []) await fn(event);
    },
  };
}

test("manifest targets /inbox standalone with 192, 512 and maskable icons", () => {
  const manifest = JSON.parse(readFileSync(path.join(publicDir, "site.webmanifest"), "utf8"));
  assert.equal(manifest.id, "/inbox");
  assert.equal(manifest.start_url, "/inbox");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.theme_color, "#090b0f");
  assert.equal(manifest.background_color, "#090b0f");
  assert.equal(manifest.scope, "/");

  const icons = manifest.icons || [];
  const findIcon = (size, purpose) =>
    icons.find((icon) => {
      const purposes = (icon.purpose || "any").split(/\s+/);
      return icon.sizes === size && purposes.includes(purpose);
    });

  const any192 = findIcon("192x192", "any");
  const any512 = findIcon("512x512", "any");
  const maskable512 = findIcon("512x512", "maskable");
  assert.ok(any192, "has a 192x192 any icon");
  assert.ok(any512, "has a 512x512 any icon");
  assert.ok(maskable512, "has a 512x512 maskable icon");
  assert.notEqual(maskable512.src, any512.src, "maskable icon has its own safe-zone artwork");

  for (const icon of icons) {
    assert.ok(icon.src.startsWith("/assets/"), `${icon.src} is local`);
    const file = path.join(publicDir, icon.src.slice(1));
    assert.ok(existsSync(file), `${icon.src} exists`);
    const [width, height] = icon.sizes.split("x").map(Number);
    assert.deepEqual(pngSize(file), { width, height }, `${icon.src} dimensions match manifest`);
  }

  const html = readFileSync(path.join(root, "index.html"), "utf8");
  assert.match(html, /<link rel="manifest" href="\/site\.webmanifest" \/>/);
});

test("install prompt is captured in the main entry before the inbox chunk loads", () => {
  const main = readFileSync(path.join(root, "src/main.jsx"), "utf8");
  assert.match(main, /window\.addEventListener\("beforeinstallprompt"/);
  assert.match(main, /event\.preventDefault\(\)/);
  assert.match(main, /captureInstallPrompt\(event\)/);
  assert.match(main, /from "\.\/lib\/installPrompt\.js"/);
  assert.ok(
    main.indexOf('addEventListener("beforeinstallprompt"') < main.indexOf("createRoot("),
    "the prompt listener is attached before React renders and requests the lazy inbox chunk",
  );
  assert.doesNotMatch(main, /serviceWorker/);

  const inbox = readFileSync(path.join(root, "src/pages/InboxPage.jsx"), "utf8");
  assert.doesNotMatch(inbox, /addEventListener\("beforeinstallprompt"/);
  assert.match(inbox, /subscribeInstallPrompt/);
  assert.match(inbox, /consumeInstallPrompt\(\)/);
  assert.match(inbox, /installUi\.showTopButton/);
  assert.match(inbox, /installUi\.showInstructions/);
  assert.match(inbox, /className="btn btn-primary install-top-btn"/);
  assert.match(inbox, /Install app/);

  for (const file of [
    "src/pages/SendPage.jsx",
    "src/pages/SetupPage.jsx",
    "src/pages/RecoverPage.jsx",
  ]) {
    const source = readFileSync(path.join(root, file), "utf8");
    assert.doesNotMatch(
      source,
      /serviceWorker|beforeinstallprompt|Install app|installPrompt/,
      `${file} does not register a worker or show install UI`,
    );
  }
});

test("captured install prompt is kept until the inbox consumes it or the app installs", () => {
  clearInstallPrompt();
  let notifications = 0;
  const unsubscribe = subscribeInstallPrompt(() => {
    notifications += 1;
  });
  const prompt = { prompt() {}, userChoice: Promise.resolve({ outcome: "accepted" }) };

  captureInstallPrompt(prompt);
  assert.equal(getInstallPrompt(), prompt);
  assert.equal(notifications, 1);

  assert.equal(consumeInstallPrompt(), prompt);
  assert.equal(getInstallPrompt(), null);
  assert.equal(notifications, 2);
  assert.equal(consumeInstallPrompt(), null);
  assert.equal(notifications, 2);

  captureInstallPrompt(prompt);
  assert.equal(notifications, 3);
  clearInstallPrompt();
  assert.equal(getInstallPrompt(), null);
  assert.equal(notifications, 4);
  clearInstallPrompt();
  assert.equal(notifications, 4);

  unsubscribe();
  captureInstallPrompt(prompt);
  assert.equal(notifications, 4);
  clearInstallPrompt();
});

test("install UI shows one-tap only for prompt mode and instructions otherwise", () => {
  const direct = getInstallUi({ canPrompt: true });
  assert.equal(direct.guidance.mode, "prompt");
  assert.equal(direct.directPrompt, true);
  assert.equal(direct.showTopButton, true);
  assert.equal(direct.showMenuInstall, true);
  assert.equal(direct.showInstructions, false);

  for (const [options, mode] of [
    [{ ios: true }, "ios"],
    [{ inAppBrowser: true, android: true, canPrompt: true }, "in-app"],
    [{}, "manual"],
  ]) {
    const ui = getInstallUi(options);
    assert.equal(ui.guidance.mode, mode);
    assert.equal(ui.directPrompt, false);
    assert.equal(ui.showTopButton, false);
    assert.equal(ui.showMenuInstall, true);
    assert.equal(ui.showInstructions, true);
  }

  const installed = getInstallUi({ standalone: true, canPrompt: true });
  assert.equal(installed.guidance.mode, "installed");
  assert.equal(installed.directPrompt, false);
  assert.equal(installed.showTopButton, false);
  assert.equal(installed.showMenuInstall, false);
  assert.equal(installed.showInstructions, false);
});

test("service worker is registered only from the inbox page with /inbox scope", () => {
  const inbox = readFileSync(path.join(root, "src/pages/InboxPage.jsx"), "utf8");
  assert.match(inbox, /\.register\("\/sw\.js", \{ scope: "\/inbox", updateViaCache: "none" \}\)/);

  for (const file of [
    "src/main.jsx",
    "src/pages/SendPage.jsx",
    "src/pages/SetupPage.jsx",
    "src/pages/RecoverPage.jsx",
  ]) {
    const source = readFileSync(path.join(root, file), "utf8");
    assert.doesNotMatch(source, /serviceWorker|\.register\(/, `${file} does not register a worker`);
  }
});

test("offline fallback page says messages need a connection and needs no inline code", () => {
  const offline = readFileSync(path.join(publicDir, "offline.html"), "utf8");
  assert.match(offline, /Messages need a connection/);
  assert.match(offline, /href="\/offline\.css"/);
  assert.match(offline, /href="\/inbox"/);
  assert.doesNotMatch(offline, /<script/i);
  assert.doesNotMatch(offline, /\sstyle=/i);
  assert.doesNotMatch(offline, /\son\w+=/i);
  assert.ok(existsSync(path.join(publicDir, "offline.css")));
});

test("CSP stays strict and only /sw.js gets a no-cache header", () => {
  const headers = readFileSync(path.join(publicDir, "_headers"), "utf8");
  const csp = headers.split("\n").find((line) => line.includes("Content-Security-Policy:")) || "";
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /font-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|fonts\.googleapis|fonts\.gstatic/);
  assert.match(headers, /\/sw\.js\s*\n\s*Cache-Control: no-cache/);
});

test("isStandalone and platform helpers handle installed, iOS and Android states", () => {
  assert.equal(isStandalone({ navigator: { standalone: true } }), true);
  assert.equal(isStandalone({ navigator: { standalone: false } }), false);
  assert.equal(
    isStandalone({ navigator: {}, matchMedia: () => ({ matches: true }) }),
    true,
  );
  assert.equal(
    isStandalone({ navigator: {}, matchMedia: () => ({ matches: false }) }),
    false,
  );
  assert.equal(
    isStandalone({
      navigator: {},
      matchMedia: () => {
        throw new Error("no matchMedia");
      },
    }),
    false,
  );

  assert.equal(isIos({ navigator: { userAgent: "iPhone OS 17_0" } }), true);
  assert.equal(isIos({ navigator: { userAgent: "iPad", platform: "MacIntel", maxTouchPoints: 5 } }), true);
  assert.equal(isIos({ navigator: { userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 0 } }), false);
  assert.equal(isIos({ navigator: { userAgent: "Android" } }), false);
  assert.equal(isAndroid({ navigator: { userAgent: "Android 14 Pixel" } }), true);
  assert.equal(isAndroid({ navigator: { userAgent: "iPhone" } }), false);
});

test("install guidance covers prompt, iOS, in-app browsers and installed state", () => {
  assert.equal(getInstallGuidance({ standalone: true }).mode, "installed");

  const prompt = getInstallGuidance({ canPrompt: true });
  assert.equal(prompt.mode, "prompt");
  assert.equal(prompt.title, "Install app");

  const ios = getInstallGuidance({ ios: true });
  assert.equal(ios.mode, "ios");
  assert.equal(ios.title, "Add to Home Screen");
  assert.match(ios.steps.join(" "), /Share/);
  assert.match(ios.steps.join(" "), /Add to Home Screen/);

  const inAppAndroid = getInstallGuidance({ inAppBrowser: true, ios: false, android: true, canPrompt: true });
  assert.equal(inAppAndroid.mode, "in-app");
  assert.equal(inAppAndroid.title, "Open in Chrome");
  assert.equal(inAppAndroid.openInChrome, true);
  assert.match(inAppAndroid.steps.join(" "), /Chrome/);

  const inAppIos = getInstallGuidance({ inAppBrowser: true, ios: true, android: false });
  assert.equal(inAppIos.mode, "in-app");
  assert.equal(inAppIos.title, "Open in Safari");
  assert.equal(inAppIos.openInChrome, false);

  const manual = getInstallGuidance({});
  assert.equal(manual.mode, "manual");
  assert.match(manual.summary, /browser menu/i);
});

test("buildChromeIntentUrl opens the same inbox URL in Chrome", () => {
  assert.equal(
    buildChromeIntentUrl("https://gecret.gecapps.workers.dev/inbox?x=1"),
    "intent://gecret.gecapps.workers.dev/inbox?x=1#Intent;scheme=https;package=com.android.chrome;end",
  );
  assert.equal(buildChromeIntentUrl("javascript:alert(1)"), null);
  assert.equal(buildChromeIntentUrl("not a url"), null);
});

test("service worker installs without skipWaiting and precaches only shell, fonts and icons", async () => {
  const sw = loadServiceWorker();
  const event = makeEvent();
  await sw.dispatch("install", event);
  await event.settle();

  assert.equal(sw.flags.skipWaiting, 0, "new worker waits for the update prompt");
  assert.equal(sw.caches.calls.addAll.length, 1);
  const { name, urls } = sw.caches.calls.addAll[0];
  assert.equal(name, CACHE_NAME);
  for (const required of [
    "/index.html",
    "/offline.html",
    "/offline.css",
    "/site.webmanifest",
    "/fonts/fredoka-latin-400.woff2",
    "/fonts/baloo-chettan-2-malayalam-400.woff2",
    "/fonts/poppins-latin-600.woff2",
    "/assets/android-chrome-192x192.png",
    "/assets/android-chrome-512x512.png",
    "/assets/android-chrome-maskable-512x512.png",
  ]) {
    assert.ok(urls.includes(required), `precache includes ${required}`);
  }
  for (const url of urls) {
    assert.doesNotMatch(url, /^\/api(\/|$)/);
    assert.doesNotMatch(url, /^\/setup(\/|$)/);
    assert.doesNotMatch(url, /turnstile/i);
  }
});

test("service worker activation removes old caches, keeps current cache and claims clients", async () => {
  const caches = makeCacheStorage({
    "gecret-inbox-v0": {},
    [CACHE_NAME]: {},
    "legacy-cache": {},
  });
  const sw = loadServiceWorker({ caches });
  const event = makeEvent();
  await sw.dispatch("activate", event);
  await event.settle();

  assert.deepEqual(caches.calls.deletes.sort(), ["gecret-inbox-v0", "legacy-cache"]);
  assert.ok(caches.store.has(CACHE_NAME));
  assert.equal(sw.flags.claim, 1);
});

test("service worker only skips waiting when asked to update", async () => {
  const sw = loadServiceWorker();
  await sw.dispatch("message", makeEvent({ data: { type: "OTHER" } }));
  assert.equal(sw.flags.skipWaiting, 0);
  await sw.dispatch("message", makeEvent({ data: { type: "SKIP_WAITING" } }));
  assert.equal(sw.flags.skipWaiting, 1);
});

test("inbox navigations are network-first with an offline fallback", async () => {
  const offlineCaches = makeCacheStorage({
    [CACHE_NAME]: {
      "/offline.html": new Response("<h1>Offline fallback</h1>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
    },
  });
  const sw = loadServiceWorker({
    caches: offlineCaches,
    fetchImpl: async () =>
      new Response("<html>fresh shell</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
  });

  const onlineEvent = makeEvent({ request: makeRequest("/inbox", { mode: "navigate" }) });
  await sw.dispatch("fetch", onlineEvent);
  await onlineEvent.settle();
  assert.equal(onlineEvent.responded, true);
  assert.equal(await onlineEvent.response.text(), "<html>fresh shell</html>");
  assert.ok(
    offlineCaches.calls.puts.some(
      (put) => put.name === CACHE_NAME && put.url === `${ORIGIN}/index.html`,
    ),
    "fresh app shell is stored",
  );

  const offlineEvent = makeEvent({ request: makeRequest("/inbox", { mode: "navigate" }) });
  // A subsequent worker instance with a failing network returns the cached offline page.
  const offlineSw = loadServiceWorker({ caches: offlineCaches });
  await offlineSw.dispatch("fetch", offlineEvent);
  await offlineEvent.settle();
  assert.equal(offlineEvent.responded, true);
  assert.equal(await offlineEvent.response.text(), "<h1>Offline fallback</h1>");

  const noCacheSw = loadServiceWorker({ caches: makeCacheStorage() });
  const fallbackEvent = makeEvent({ request: makeRequest("/inbox", { mode: "navigate" }) });
  await noCacheSw.dispatch("fetch", fallbackEvent);
  await fallbackEvent.settle();
  assert.equal(fallbackEvent.response.status, 503);
  assert.match(await fallbackEvent.response.text(), /Messages need a connection/);

  const gatewaySw = loadServiceWorker({
    caches: offlineCaches,
    fetchImpl: async () => new Response("Bad Gateway", { status: 502 }),
  });
  const gatewayEvent = makeEvent({ request: makeRequest("/inbox", { mode: "navigate" }) });
  await gatewaySw.dispatch("fetch", gatewayEvent);
  await gatewayEvent.settle();
  assert.equal(await gatewayEvent.response.text(), "<h1>Offline fallback</h1>");
});

test("service worker push shows only the fixed title and notification click opens or focuses /inbox", async () => {
  const sw = loadServiceWorker();
  const pushEvent = makeEvent({
    data: {
      json: () => ({ title: "secret message text" }),
      text: () => "secret message text",
    },
  });
  await sw.dispatch("push", pushEvent);
  await pushEvent.settle();

  assert.equal(sw.notifications.length, 1);
  const [notification] = sw.notifications;
  assert.equal(notification.title, "New anonymous message");
  assert.equal(notification.options.data.url, "/inbox");
  assert.equal(notification.options.icon, "/assets/android-chrome-192x192.png");
  assert.equal(notification.options.badge, "/assets/favicon-32x32.png");
  assert.doesNotMatch(JSON.stringify(notification), /secret|message text/);

  const swSource = readFileSync(path.join(publicDir, "sw.js"), "utf8");
  const pushHandler = swSource.slice(
    swSource.indexOf('self.addEventListener("push"'),
    swSource.indexOf('self.addEventListener("notificationclick"'),
  );
  assert.ok(pushHandler.length > 0, "push handler exists");
  assert.doesNotMatch(pushHandler, /event\.data|payload/i, "push payload is ignored");
  assert.match(pushHandler, /New anonymous message/);

  // A click closes the notification and opens /inbox when no inbox window exists.
  const clickEvent = makeEvent({
    notification: {
      closed: false,
      close() {
        this.closed = true;
      },
    },
  });
  await sw.dispatch("notificationclick", clickEvent);
  await clickEvent.settle();
  assert.equal(clickEvent.notification.closed, true);
  assert.deepEqual(sw.opened, [`${ORIGIN}/inbox`]);

  // An existing /inbox window is focused instead of opening another.
  const focusedSw = loadServiceWorker({
    windows: [
      { url: `${ORIGIN}/to/alice` },
      { url: `${ORIGIN}/inbox` },
    ],
  });
  const focusEvent = makeEvent({
    notification: {
      close() {},
    },
  });
  await focusedSw.dispatch("notificationclick", focusEvent);
  await focusEvent.settle();
  assert.deepEqual(focusedSw.focused, [`${ORIGIN}/inbox`]);
  assert.equal(focusedSw.opened.length, 0);

  // An unrelated same-origin window still opens /inbox.
  const unrelatedSw = loadServiceWorker({
    windows: [{ url: `${ORIGIN}/to/alice` }],
  });
  const unrelatedEvent = makeEvent({ notification: { close() {} } });
  await unrelatedSw.dispatch("notificationclick", unrelatedEvent);
  await unrelatedEvent.settle();
  assert.deepEqual(unrelatedSw.opened, [`${ORIGIN}/inbox`]);
});

test("service worker never intercepts /api, Authorization, /setup or Turnstile requests", async () => {
  const caches = makeCacheStorage();
  const sw = loadServiceWorker({
    caches,
    fetchImpl: async () => new Response("network", { status: 200 }),
  });

  const blocked = [
    makeRequest("/api/inbox", { mode: "cors" }),
    makeRequest("/api/submit", { method: "POST" }),
    makeRequest("/assets/index-abc123.js", {
      headers: { Authorization: "Gecret alice:secret" },
    }),
    makeRequest("/setup", { mode: "navigate" }),
    makeRequest("/setup?invite=abc", { mode: "navigate" }),
    makeRequest("/setup/extra", { mode: "navigate" }),
    makeRequest("/inbox", {
      mode: "navigate",
      headers: { Authorization: "Gecret alice:secret" },
    }),
    makeRequest("https://challenges.cloudflare.com/turnstile/v0/api.js", { mode: "cors" }),
    makeRequest("/to/alice", { mode: "navigate" }),
    makeRequest("/recover", { mode: "navigate" }),
    makeRequest("/assets/index-abc123.js", { method: "POST" }),
    makeRequest("/assets/index-abc123.js", { headers: { Range: "bytes=0-10" } }),
  ];

  for (const request of blocked) {
    const event = makeEvent({ request });
    await sw.dispatch("fetch", event);
    await event.settle();
    assert.equal(event.responded, false, `${request.method} ${request.url} is left to the browser`);
  }
  assert.equal(caches.calls.puts.length, 0);
  assert.equal(sw.fetches.length, 0);
});

test("service worker cache-first caches only allowed assets and fonts", async () => {
  const caches = makeCacheStorage();
  const sw = loadServiceWorker({
    caches,
    fetchImpl: async (request) =>
      new Response(`network:${new URL(request.url).pathname}`, { status: 200 }),
  });

  for (const url of [
    "/assets/index-abc123.js",
    "/assets/StoryCardExport-def456.js",
    "/assets/favicon-32x32.png",
    "/fonts/fredoka-latin-400.woff2",
    "/fonts/poppins-latin-600.woff2",
    "/site.webmanifest",
  ]) {
    const event = makeEvent({ request: makeRequest(url) });
    await sw.dispatch("fetch", event);
    await event.settle();
    assert.equal(event.responded, true, `${url} is handled`);
    assert.equal(await event.response.text(), `network:${url}`);
  }
  const cachedUrls = caches.calls.puts.map((put) => put.url);
  assert.ok(cachedUrls.includes(`${ORIGIN}/assets/index-abc123.js`));
  assert.ok(cachedUrls.includes(`${ORIGIN}/fonts/fredoka-latin-400.woff2`));
  assert.ok(cachedUrls.includes(`${ORIGIN}/fonts/poppins-latin-600.woff2`));
  assert.ok(cachedUrls.includes(`${ORIGIN}/assets/favicon-32x32.png`));

  const fetchesBefore = sw.fetches.length;
  const repeat = makeEvent({ request: makeRequest("/fonts/fredoka-latin-400.woff2") });
  await sw.dispatch("fetch", repeat);
  await repeat.settle();
  assert.equal(sw.fetches.length, fetchesBefore, "cached font is served without the network");

  const uncacheable = makeEvent({ request: makeRequest("/manifest-other.json") });
  await sw.dispatch("fetch", uncacheable);
  await uncacheable.settle();
  assert.equal(uncacheable.responded, false, "unknown paths are not intercepted");
});
