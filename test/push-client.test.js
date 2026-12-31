import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PUSH_SUBSCRIPTION_NOTICE,
  getExistingPushSubscription,
  getNotificationPermission,
  getPushGuidance,
  isPushConfigured,
  isPushSupported,
  removeLocalPushSubscription,
  subscribeToPush,
  unsubscribeFromPush,
  urlBase64ToUint8Array,
} from "../src/lib/push.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const PUBLIC_KEY_BYTES = new Uint8Array(65);
PUBLIC_KEY_BYTES[0] = 0x04;
PUBLIC_KEY_BYTES.fill(7, 1);
const PUBLIC_KEY = Buffer.from(PUBLIC_KEY_BYTES).toString("base64url");

const P256DH = Buffer.from([0x04, ...new Uint8Array(64).fill(9)]).toString("base64url");
const AUTH = Buffer.from(new Uint8Array(16).fill(2)).toString("base64url");

function makeSubscription({
  endpoint = "https://fcm.googleapis.com/fcm/send/device-1",
  p256dh = P256DH,
  auth = AUTH,
  applicationServerKey,
} = {}) {
  const subscription = {
    endpoint,
    options: applicationServerKey ? { applicationServerKey } : undefined,
    unsubscribed: 0,
    async unsubscribe() {
      subscription.unsubscribed += 1;
      return true;
    },
    toJSON() {
      return { endpoint, keys: { p256dh, auth } };
    },
  };
  return subscription;
}

function makeEnvironment({
  permission = "default",
  requestResult = "granted",
  registration = null,
  fetchImpl,
  pushManagerAvailable = true,
  existingSubscription = null,
} = {}) {
  const calls = { permission: 0, fetch: [], subscribe: 0, getRegistration: 0 };
  const notification = {
    permission,
    async requestPermission() {
      calls.permission += 1;
      const result = typeof requestResult === "function" ? requestResult() : requestResult;
      notification.permission = result;
      return result;
    },
  };

  const pushManager = pushManagerAvailable
    ? {
        async getSubscription() {
          return typeof existingSubscription === "function"
            ? existingSubscription()
            : existingSubscription;
        },
        async subscribe(options) {
          calls.subscribe += 1;
          if (typeof registration?.subscribeResult === "function") {
            return registration.subscribeResult(options);
          }
          return registration?.subscribeResult || existingSubscription;
        },
      }
    : undefined;

  const serviceWorker = {
    async getRegistration() {
      calls.getRegistration += 1;
      return {
        pushManager,
        subscribeResult: registration?.subscribeResult,
      };
    },
  };

  const env = {
    isSecureContext: true,
    Notification: notification,
    PushManager: function PushManager() {},
    navigator: { serviceWorker },
    fetch:
      fetchImpl ||
      (async (url, init) => {
        calls.fetch.push({ url, init });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
  };
  return { env, calls, notification, pushManager };
}

test("push guidance covers in-app, unsupported, unavailable, iOS install, denied, subscribed and available", () => {
  const inApp = getPushGuidance({
    inAppBrowser: true,
    supported: true,
    configured: true,
    permission: "default",
  });
  assert.equal(inApp.mode, "in-app");
  assert.equal(inApp.canSubscribe, false);
  assert.match(inApp.message, /in-app browsers/);

  const unsupported = getPushGuidance({ supported: false });
  assert.equal(unsupported.mode, "unsupported");
  assert.equal(unsupported.canSubscribe, false);

  const unavailable = getPushGuidance({ supported: true, configured: false });
  assert.equal(unavailable.mode, "unavailable");
  assert.equal(unavailable.canSubscribe, false);

  const iosInstall = getPushGuidance({
    supported: true,
    configured: true,
    ios: true,
    standalone: false,
    permission: "default",
  });
  assert.equal(iosInstall.mode, "ios-install");
  assert.equal(iosInstall.canSubscribe, false);
  assert.match(iosInstall.message, /Add to Home Screen/);

  // iOS Safari often hides PushManager outside installed standalone PWAs, so the
  // install-first guidance must win over the generic unsupported message.
  const iosBrowserWithoutPush = getPushGuidance({
    supported: false,
    configured: true,
    ios: true,
    standalone: false,
    permission: "unsupported",
  });
  assert.equal(iosBrowserWithoutPush.mode, "ios-install");
  assert.equal(iosBrowserWithoutPush.canSubscribe, false);

  const iosInstalled = getPushGuidance({
    supported: true,
    configured: true,
    ios: true,
    standalone: true,
    permission: "default",
  });
  assert.equal(iosInstalled.mode, "available");
  assert.equal(iosInstalled.canSubscribe, true);

  const denied = getPushGuidance({
    supported: true,
    configured: true,
    permission: "denied",
  });
  assert.equal(denied.mode, "denied");
  assert.equal(denied.canSubscribe, false);
  assert.match(denied.message, /blocked/);

  const enabled = getPushGuidance({
    supported: true,
    configured: true,
    permission: "granted",
    subscribed: true,
  });
  assert.equal(enabled.mode, "enabled");
  assert.equal(enabled.canSubscribe, true);

  const available = getPushGuidance({
    supported: true,
    configured: true,
    permission: "default",
  });
  assert.equal(available.mode, "available");
  assert.equal(available.canSubscribe, true);
  assert.equal(available.message, "");
});

test("push support and permission helpers handle missing browser APIs", () => {
  const supported = {
    isSecureContext: true,
    Notification: { permission: "default" },
    PushManager: function PushManager() {},
    navigator: { serviceWorker: { getRegistration() {} } },
  };
  assert.equal(isPushSupported(supported), true);
  assert.equal(isPushSupported({ ...supported, isSecureContext: false }), false);
  assert.equal(isPushSupported({ ...supported, Notification: undefined }), false);
  assert.equal(isPushSupported({ ...supported, PushManager: undefined }), false);
  assert.equal(isPushSupported({ ...supported, navigator: {} }), false);
  assert.equal(isPushSupported({ ...supported, navigator: { serviceWorker: {} } }), false);

  assert.equal(getNotificationPermission({}), "unsupported");
  assert.equal(getNotificationPermission({ Notification: { permission: "granted" } }), "granted");
  assert.equal(getNotificationPermission({ Notification: { permission: "denied" } }), "denied");
  assert.equal(getNotificationPermission({ Notification: { permission: "default" } }), "default");
  assert.equal(getNotificationPermission({ Notification: { permission: "weird" } }), "default");
});

test("VAPID public keys are parsed strictly from base64url", () => {
  assert.deepEqual(Array.from(urlBase64ToUint8Array("AQID")), [1, 2, 3]);
  assert.throws(() => urlBase64ToUint8Array("not valid!"));
  assert.equal(isPushConfigured(PUBLIC_KEY), true);
  assert.equal(isPushConfigured(`  ${PUBLIC_KEY}  `), true);
  assert.equal(isPushConfigured(""), false);
  assert.equal(isPushConfigured(PUBLIC_KEY.slice(0, -1)), false);
  assert.equal(
    isPushConfigured(Buffer.from(new Uint8Array(65).fill(3)).toString("base64url")),
    false,
    "must start with the uncompressed point marker 0x04",
  );
  assert.equal(
    isPushConfigured(Buffer.from(new Uint8Array(64).fill(3)).toString("base64url")),
    false,
  );
});

test("subscribeToPush asks permission only on call and posts only endpoint and keys with owner auth", async () => {
  const subscription = makeSubscription();
  const { env, calls, notification } = makeEnvironment({
    permission: "default",
    requestResult: "granted",
    existingSubscription: null,
  });
  env.navigator.serviceWorker.getRegistration = async () => ({
    pushManager: {
      async getSubscription() {
        return null;
      },
      async subscribe(options) {
        calls.subscribe += 1;
        assert.equal(options.userVisibleOnly, true);
        assert.deepEqual(
          Array.from(options.applicationServerKey),
          Array.from(urlBase64ToUint8Array(PUBLIC_KEY)),
        );
        return subscription;
      },
    },
  });

  assert.equal(calls.permission, 0, "importing/creating the helpers never asks for permission");
  assert.equal(notification.permission, "default");

  const result = await subscribeToPush({
    handle: "alice",
    loginKey: "alice-login-key",
    env,
    vapidPublicKey: PUBLIC_KEY,
  });
  assert.equal(result.ok, true);
  assert.equal(result.subscription, subscription);
  assert.equal(calls.permission, 1);
  assert.equal(calls.subscribe, 1);
  assert.equal(calls.fetch.length, 1);

  const [{ url, init }] = calls.fetch;
  assert.equal(url, "/api/push/subscribe");
  assert.equal(init.method, "POST");
  assert.equal(init.credentials, "omit");
  assert.equal(init.cache, "no-store");
  assert.equal(init.headers.Authorization, "Gecret alice:alice-login-key");
  assert.equal(init.headers["Content-Type"], "application/json");
  const body = JSON.parse(init.body);
  assert.deepEqual(body, {
    endpoint: subscription.endpoint,
    keys: { p256dh: P256DH, auth: AUTH },
  });
  assert.deepEqual(Object.keys(body).sort(), ["endpoint", "keys"]);
  assert.deepEqual(Object.keys(body.keys).sort(), ["auth", "p256dh"]);
});

test("subscribeToPush handles denied permission, unsupported browsers and unconfigured keys", async () => {
  const denied = makeEnvironment({ permission: "default", requestResult: "denied" });
  const deniedResult = await subscribeToPush({
    handle: "alice",
    loginKey: "k",
    env: denied.env,
    vapidPublicKey: PUBLIC_KEY,
  });
  assert.deepEqual(deniedResult, { ok: false, reason: "denied" });
  assert.equal(denied.calls.permission, 1);
  assert.equal(denied.calls.fetch.length, 0);
  assert.equal(denied.calls.getRegistration, 0, "no registration work before permission");

  const notGranted = makeEnvironment({ permission: "default", requestResult: "default" });
  const notGrantedResult = await subscribeToPush({
    handle: "alice",
    loginKey: "k",
    env: notGranted.env,
    vapidPublicKey: PUBLIC_KEY,
  });
  assert.deepEqual(notGrantedResult, { ok: false, reason: "not-granted" });
  assert.equal(notGranted.calls.fetch.length, 0);

  const unsupportedEnv = { isSecureContext: true, navigator: {} };
  assert.deepEqual(
    await subscribeToPush({
      handle: "alice",
      loginKey: "k",
      env: unsupportedEnv,
      vapidPublicKey: PUBLIC_KEY,
    }),
    { ok: false, reason: "unsupported" },
  );

  const unconfigured = makeEnvironment({ permission: "granted" });
  assert.deepEqual(
    await subscribeToPush({
      handle: "alice",
      loginKey: "k",
      env: unconfigured.env,
      vapidPublicKey: "",
    }),
    { ok: false, reason: "unavailable" },
  );
  assert.equal(unconfigured.calls.permission, 0);
  assert.equal(unconfigured.calls.fetch.length, 0);
});

test("subscribeToPush reuses matching subscriptions and replaces stale-key subscriptions", async () => {
  // Matching existing subscription: no new subscribe call and no unsubscribe.
  const matching = makeSubscription({
    endpoint: "https://fcm.googleapis.com/fcm/send/matching",
    applicationServerKey: urlBase64ToUint8Array(PUBLIC_KEY),
  });
  const matchEnv = makeEnvironment({
    permission: "granted",
    existingSubscription: matching,
  });
  const matched = await subscribeToPush({
    handle: "alice",
    loginKey: "k",
    env: matchEnv.env,
    vapidPublicKey: PUBLIC_KEY,
  });
  assert.equal(matched.ok, true);
  assert.equal(matchEnv.calls.subscribe, 0);
  assert.equal(matching.unsubscribed, 0);
  assert.equal(matchEnv.calls.fetch.length, 1);

  // Existing subscription created with a different VAPID key is replaced.
  const oldKey = new Uint8Array(65);
  oldKey[0] = 0x04;
  oldKey.fill(1, 1);
  const stale = makeSubscription({
    endpoint: "https://fcm.googleapis.com/fcm/send/stale",
    applicationServerKey: oldKey,
  });
  const replacement = makeSubscription({
    endpoint: "https://fcm.googleapis.com/fcm/send/replacement",
  });
  const replaceEnv = makeEnvironment({
    permission: "granted",
    existingSubscription: () => (stale.unsubscribed === 0 ? stale : null),
  });
  replaceEnv.env.navigator.serviceWorker.getRegistration = async () => ({
    pushManager: {
      async getSubscription() {
        return stale.unsubscribed === 0 ? stale : null;
      },
      async subscribe() {
        replaceEnv.calls.subscribe += 1;
        return replacement;
      },
    },
  });
  const replaced = await subscribeToPush({
    handle: "alice",
    loginKey: "k",
    env: replaceEnv.env,
    vapidPublicKey: PUBLIC_KEY,
  });
  assert.equal(replaced.ok, true);
  assert.equal(stale.unsubscribed, 1);
  assert.equal(replaceEnv.calls.subscribe, 1);
  assert.equal(replaced.subscription, replacement);
  assert.equal(JSON.parse(replaceEnv.calls.fetch[0].init.body).endpoint, replacement.endpoint);
});

test("subscribeToPush cleans up the browser subscription on 401, server error and network failure", async () => {
  for (const [name, fetchImpl, reason] of [
    [
      "401",
      async () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
      "unauthorized",
    ],
    [
      "500",
      async () => new Response(JSON.stringify({ error: "server_error" }), { status: 500 }),
      "server",
    ],
    [
      "network",
      async () => {
        throw new TypeError("offline");
      },
      "network",
    ],
  ]) {
    const subscription = makeSubscription();
    const { env, calls } = makeEnvironment({
      permission: "granted",
      existingSubscription: () => (subscription.unsubscribed === 0 ? subscription : null),
      fetchImpl,
    });
    env.navigator.serviceWorker.getRegistration = async () => ({
      pushManager: {
        async getSubscription() {
          return subscription;
        },
        async subscribe() {
          calls.subscribe += 1;
          return subscription;
        },
      },
    });
    const result = await subscribeToPush({
      handle: "alice",
      loginKey: "k",
      env,
      vapidPublicKey: PUBLIC_KEY,
    });
    assert.deepEqual(result, { ok: false, reason }, name);
    assert.equal(subscription.unsubscribed, 1, `${name} cleans up local subscription`);
    assert.equal(calls.subscribe, 0, name);
  }
});

test("subscribeToPush rejects malformed subscription data and unsubscribes it", async () => {
  const malformed = {
    endpoint: "https://fcm.googleapis.com/fcm/send/bad",
    options: { applicationServerKey: urlBase64ToUint8Array(PUBLIC_KEY) },
    unsubscribed: 0,
    async unsubscribe() {
      malformed.unsubscribed += 1;
    },
    toJSON() {
      return { endpoint: malformed.endpoint, keys: { p256dh: P256DH } };
    },
  };
  const { env, calls } = makeEnvironment({
    permission: "granted",
    existingSubscription: malformed,
  });
  const result = await subscribeToPush({
    handle: "alice",
    loginKey: "k",
    env,
    vapidPublicKey: PUBLIC_KEY,
  });
  assert.deepEqual(result, { ok: false, reason: "subscribe-failed" });
  assert.equal(malformed.unsubscribed, 1);
  assert.equal(calls.fetch.length, 0);
});

test("unsubscribeFromPush always unsubscribes locally even when the server call fails", async () => {
  const subscription = makeSubscription();
  const { env, calls } = makeEnvironment({
    permission: "granted",
    existingSubscription: subscription,
  });
  const result = await unsubscribeFromPush({
    handle: "alice",
    loginKey: "alice-login-key",
    env,
  });
  assert.equal(result.ok, true);
  assert.equal(subscription.unsubscribed, 1);
  assert.equal(calls.fetch.length, 1);
  assert.equal(calls.fetch[0].url, "/api/push/unsubscribe");

  const failingSubscription = makeSubscription();
  const failingEnv = makeEnvironment({
    permission: "granted",
    existingSubscription: failingSubscription,
    fetchImpl: async () => {
      throw new TypeError("offline");
    },
  }).env;
  const failed = await unsubscribeFromPush({
    handle: "alice",
    loginKey: "alice-login-key",
    env: failingEnv,
  });
  assert.equal(failed.ok, true);
  assert.equal(failingSubscription.unsubscribed, 1);

  const noNetworkSubscription = makeSubscription();
  let fetchCalls = 0;
  const noNetworkEnv = makeEnvironment({
    permission: "granted",
    existingSubscription: noNetworkSubscription,
    fetchImpl: async () => {
      fetchCalls += 1;
      return new Response(null, { status: 200 });
    },
  }).env;
  assert.equal(await getExistingPushSubscription(noNetworkEnv), noNetworkSubscription);
  await removeLocalPushSubscription(noNetworkEnv);
  assert.equal(noNetworkSubscription.unsubscribed, 1);
  assert.equal(fetchCalls, 0);
  assert.equal(await getExistingPushSubscription({ isSecureContext: true, navigator: {} }), null);
});

test("unsubscribeFromPush sends the authenticated unsubscribe request shape", async () => {
  const subscription = makeSubscription({
    endpoint: "https://updates.push.services.mozilla.com/wpush/v2/abc",
  });
  const fetchCalls = [];
  const { env } = makeEnvironment({ permission: "granted", existingSubscription: subscription });
  env.fetch = async (url, init) => {
    fetchCalls.push({ url, init });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  await unsubscribeFromPush({ handle: "alice", loginKey: "alice-login-key", env });
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, "/api/push/unsubscribe");
  assert.equal(fetchCalls[0].init.method, "POST");
  assert.equal(fetchCalls[0].init.credentials, "omit");
  assert.equal(fetchCalls[0].init.cache, "no-store");
  assert.equal(fetchCalls[0].init.headers.Authorization, "Gecret alice:alice-login-key");
  assert.deepEqual(JSON.parse(fetchCalls[0].init.body), { endpoint: subscription.endpoint });
});

test("inbox toggle subscribes on tap, discloses storage and cleans up on logout, reset and 401", () => {
  const inbox = readFileSync(path.join(root, "src/pages/InboxPage.jsx"), "utf8");
  assert.match(inbox, /Enable notifications/);
  assert.match(inbox, /PUSH_SUBSCRIPTION_NOTICE/);
  assert.match(inbox, /role="menuitemcheckbox"/);
  assert.match(inbox, /onClick=\{togglePushNotifications\}/);
  assert.equal(
    (inbox.match(/subscribeToPush\(/g) || []).length,
    1,
    "subscribeToPush is called only from the toggle handler",
  );
  assert.doesNotMatch(inbox, /requestPermission/, "permission is requested only inside push.js");
  assert.match(inbox, /isInAppBrowser\(navigator\.userAgent\)/);
  assert.match(inbox, /getPushGuidance\(/);
  assert.match(inbox, /isPushSupported\(\)/);
  assert.match(inbox, /isPushConfigured\(\)/);
  assert.match(inbox, /unsubscribeFromPush\(/);
  assert.match(inbox, /removeLocalPushSubscription\(/);
  assert.match(
    PUSH_SUBSCRIPTION_NOTICE,
    /push subscription/i,
    "the settings notice discloses that the push subscription is stored",
  );

  const sendPage = readFileSync(path.join(root, "src/pages/SendPage.jsx"), "utf8");
  assert.match(sendPage, /New anonymous message/);
  assert.match(sendPage, /no message text, sender/i);

  const ownerScript = readFileSync(path.join(root, "scripts/remove-remote-owner.mjs"), "utf8");
  assert.match(ownerScript, /DELETE FROM push_subscriptions/);

  const swSource = readFileSync(path.join(root, "public/sw.js"), "utf8");
  assert.match(swSource, /addEventListener\("push"/);
  assert.match(swSource, /addEventListener\("notificationclick"/);
  assert.match(swSource, /New anonymous message/);

  for (const file of [
    "src/main.jsx",
    "src/pages/SendPage.jsx",
    "src/pages/SetupPage.jsx",
    "src/pages/RecoverPage.jsx",
  ]) {
    const source = readFileSync(path.join(root, file), "utf8");
    assert.doesNotMatch(
      source,
      /requestPermission|subscribeToPush|Enable notifications|VAPID|push\.js/,
      `${file} does not request notification permission or show push UI`,
    );
  }
});
