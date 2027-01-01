import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import RecoveryDetails from "../components/RecoveryDetails.jsx";
import Shell from "../components/Shell.jsx";
import { decryptWith } from "../lib/crypto.js";
import { formatMessageDateTime } from "../lib/messageDay.js";
import { checkLoginKey, ownerAuthHeaders } from "../lib/ownerApi.js";
import { importOwnerPrivateKey, privateKeyMatchesPublicKey } from "../lib/ownerKey.js";
import { generateOwnerCredentials } from "../lib/recovery.js";
import { buildSendLink } from "../lib/sendLink.js";
import { clearSession, loadSession, saveSession } from "../lib/session.js";
import {
  buildChromeIntentUrl,
  getInstallUi,
  isAndroid,
  isInAppBrowser,
  isIos,
  isStandalone,
} from "../lib/pwa.js";
import {
  clearInstallPrompt,
  consumeInstallPrompt,
  getInstallPrompt,
  subscribeInstallPrompt,
} from "../lib/installPrompt.js";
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
} from "../lib/push.js";
import "../inboxFonts.css";

const HANDLE_RE = /^[a-z0-9_]{3,20}$/;
const LOGIN_KEY_RE = /^[A-Za-z0-9_-]{1,256}$/;
const PAGE_LIMIT = 20;
const MENU_ITEM_SELECTOR =
  '[role="menuitem"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled)';
const MESSAGE_CARD_TONES = ["mint", "sky", "violet", "amber"];
const SHORT_MESSAGE_MAX_CHARS = 120;

function isShortMessage(message) {
  return message.status === "ok" && message.text.length <= SHORT_MESSAGE_MAX_CHARS;
}

// Story-card canvas code and dependencies stay out of the public/send bundle and
// load only when an owner opens a story preview.
const StoryCardExport = lazy(() => import("../components/StoryCardExport.jsx"));

const ERRORS = {
  network: "Couldn't reach the server. Check your connection and try again.",
  server: "Something went wrong on our side. Please try again in a moment.",
  unauthorized: "Wrong handle or login key.",
  rateLimited: "Too many failed attempts. Please try again later.",
  badPrivateKey: "That private key isn't valid. Paste the full PKCS#8 base64 key.",
  keyMismatch: "This private key doesn't match that handle's public key.",
  keyCheck: "Couldn't check your private key. Make sure it was copied completely.",
  noStorage: "Couldn't save your login on this device. Private browsing may block storage.",
  resetKeyGen: "Couldn't generate new keys in this browser. Try opening this page in Chrome.",
  resetUnconfirmed:
    "Couldn't confirm whether the reset finished. Your new recovery code is still here — keep this page open and try again.",
  resetNetworkUnconfirmed:
    "Couldn't reach the server to confirm. Your new recovery code is still here — keep this page open and try again.",
  resetStorage:
    "Your keys were reset, but this browser couldn't save the new login. Save your new recovery code and use Recover on the login page.",
  resetServer: "Something went wrong on our side. Your new recovery code is still here — try again.",
};

function authHeaders(session) {
  return ownerAuthHeaders(session.handle, session.loginKey);
}

function isValidStoredSession(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof value.handle === "string" &&
      HANDLE_RE.test(value.handle) &&
      typeof value.loginKey === "string" &&
      LOGIN_KEY_RE.test(value.loginKey) &&
      typeof value.displayName === "string" &&
      typeof value.publicKey === "string" &&
      value.privateKey &&
      typeof value.privateKey === "object" &&
      value.privateKey.type === "private" &&
      value.privateKey.extractable === false &&
      value.privateKey.algorithm &&
      value.privateKey.algorithm.name === "ECDH",
  );
}

async function decryptItem(privateKey, raw) {
  try {
    const text = await decryptWith(privateKey, {
      ephemeral_pub: raw?.ephemeral_pub,
      iv: raw?.iv,
      ciphertext: raw?.ciphertext,
    });
    return { ...raw, status: "ok", text };
  } catch {
    // One bad message must never break the rest of the list.
    return { ...raw, status: "failed", text: null };
  }
}

async function decryptPage(privateKey, items) {
  return Promise.all(items.map((item) => decryptItem(privateKey, item)));
}

function UpdateBanner({ visible, busy, onUpdate }) {
  if (!visible) return null;
  return (
    <div className="update-banner">
      <span className="update-banner-text" role="status" aria-live="polite">
        Update available
      </span>
      <button
        type="button"
        className="btn btn-primary update-banner-btn"
        onClick={onUpdate}
        disabled={busy}
      >
        {busy ? "Updating…" : "Update now"}
      </button>
    </div>
  );
}

export default function InboxPage() {
  const [phase, setPhase] = useState("loading"); // loading | loggedOut | loggedIn
  const [session, setSession] = useState(null);
  const [initialPayload, setInitialPayload] = useState(null);
  const [installed, setInstalled] = useState(() => isStandalone());
  const [promptAvailable, setPromptAvailable] = useState(() => Boolean(getInstallPrompt()));
  const [installBusy, setInstallBusy] = useState(false);
  const [installNotice, setInstallNotice] = useState("");
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const mounted = useRef(true);
  const waitingWorkerRef = useRef(null);
  const registrationRef = useRef(null);
  const reloadAfterUpdateRef = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const update = () => {
      const available = Boolean(getInstallPrompt());
      setPromptAvailable(available);
      if (available) setInstallNotice("");
    };
    update();
    return subscribeInstallPrompt(update);
  }, []);

  useEffect(() => {
    function onAppInstalled() {
      clearInstallPrompt();
      setInstalled(true);
    }
    window.addEventListener("appinstalled", onAppInstalled);
    let displayMode = null;
    try {
      displayMode = window.matchMedia("(display-mode: standalone)");
    } catch {
      displayMode = null;
    }
    function onDisplayModeChange() {
      if (displayMode?.matches) setInstalled(true);
    }
    displayMode?.addEventListener?.("change", onDisplayModeChange);
    return () => {
      window.removeEventListener("appinstalled", onAppInstalled);
      displayMode?.removeEventListener?.("change", onDisplayModeChange);
    };
  }, []);

  useEffect(() => {
    if (!import.meta.env.PROD) return;
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    let cancelled = false;
    let registration = null;

    function showWaiting(reg) {
      if (!reg?.waiting || !navigator.serviceWorker.controller) return;
      waitingWorkerRef.current = reg.waiting;
      setUpdateAvailable(true);
    }

    function watchInstalling(worker) {
      if (!worker) return;
      worker.addEventListener("statechange", () => {
        if (worker.state === "installed" && navigator.serviceWorker.controller) {
          waitingWorkerRef.current = worker;
          setUpdateAvailable(true);
        }
      });
    }

    function onControllerChange() {
      if (!reloadAfterUpdateRef.current) return;
      reloadAfterUpdateRef.current = false;
      window.location.reload();
    }

    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        registration?.update().catch(() => {});
      }
    }

    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    navigator.serviceWorker
      .register("/sw.js", { scope: "/inbox", updateViaCache: "none" })
      .then((reg) => {
        if (cancelled) return;
        registration = reg;
        registrationRef.current = reg;
        showWaiting(reg);
        if (reg.installing) watchInstalling(reg.installing);
        reg.addEventListener("updatefound", () => watchInstalling(reg.installing));
      })
      .catch(() => {});
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
    };
  }, []);

  function applyUpdate() {
    const waiting = waitingWorkerRef.current || registrationRef.current?.waiting;
    if (!waiting) {
      window.location.reload();
      return;
    }
    reloadAfterUpdateRef.current = true;
    setUpdateBusy(true);
    waiting.postMessage({ type: "SKIP_WAITING" });
  }

  async function triggerInstall() {
    if (installBusy) return;
    const promptEvent = consumeInstallPrompt();
    if (!promptEvent) return;
    setInstallBusy(true);
    setInstallNotice("");
    try {
      await promptEvent.prompt();
      let choice = null;
      try {
        choice = await promptEvent.userChoice;
      } catch {
        choice = null;
      }
      if (choice?.outcome === "accepted") {
        setInstalled(true);
        return;
      }
      setInstallNotice("Install was dismissed. You can use your browser menu to install it later.");
    } catch {
      setInstallNotice(
        "Couldn't open the install prompt. Use your browser menu to add Gecret to your home screen.",
      );
    } finally {
      if (mounted.current) setInstallBusy(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    loadSession()
      .then((stored) => {
        if (cancelled) return;
        if (isValidStoredSession(stored)) {
          setSession(stored);
          setInitialPayload(null);
          setPhase("loggedIn");
        } else {
          if (stored !== null) clearSession().catch(() => {});
          setPhase("loggedOut");
        }
      })
      .catch(() => {
        if (!cancelled) setPhase("loggedOut");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    document.title = "Inbox · Gecret";
  }, []);

  const handleLogin = useCallback((nextSession, payload) => {
    setInitialPayload(payload);
    setSession(nextSession);
    setPhase("loggedIn");
  }, []);

  const handleSessionChange = useCallback((nextSession) => {
    setInitialPayload(null);
    setSession(nextSession);
  }, []);

  const handleLogout = useCallback(async (currentSession) => {
    if (currentSession) {
      await unsubscribeFromPush({
        handle: currentSession.handle,
        loginKey: currentSession.loginKey,
      }).catch(() => {});
    }
    await clearSession();
    setSession(null);
    setInitialPayload(null);
    setPhase("loggedOut");
  }, []);

  // A 401 on an authenticated inbox request means the saved key is stale (for example
  // another device reset the keys). Drop it and go straight to recovery.
  const handleUnauthorized = useCallback(async () => {
    await removeLocalPushSubscription().catch(() => {});
    try {
      await clearSession();
    } catch {
      // Best effort: navigation to /recover still removes this page from use.
    }
    window.location.assign("/recover");
  }, []);

  const installUi = getInstallUi({
    standalone: installed,
    inAppBrowser: isInAppBrowser(navigator.userAgent),
    ios: isIos(),
    android: isAndroid(),
    canPrompt: promptAvailable,
  });
  const topAction =
    !installed && (installUi.showTopButton || installNotice) ? (
      <div className="install-top">
        {installUi.showTopButton ? (
          <button
            type="button"
            className="btn btn-primary install-top-btn"
            onClick={triggerInstall}
            disabled={installBusy}
          >
            Install app
          </button>
        ) : null}
        {installNotice ? (
          <p className="install-top-notice" role="status">
            {installNotice}
          </p>
        ) : null}
      </div>
    ) : null;

  let content;
  if (phase === "loading") {
    content = (
      <Shell topAction={topAction}>
        <section className="card status" aria-busy="true">
          <span className="spinner" aria-hidden="true" />
          <p className="status-body">Loading…</p>
        </section>
      </Shell>
    );
  } else if (phase === "loggedIn" && session) {
    content = (
      <Inbox
        session={session}
        initialPayload={initialPayload}
        onLogout={handleLogout}
        onUnauthorized={handleUnauthorized}
        onSessionChange={handleSessionChange}
        topAction={topAction}
        installUi={installUi}
        installed={installed}
        onInstall={triggerInstall}
        onClearInstallNotice={() => setInstallNotice("")}
      />
    );
  } else {
    content = <LoginForm onLogin={handleLogin} topAction={topAction} />;
  }

  return (
    <>
      <UpdateBanner visible={updateAvailable} busy={updateBusy} onUpdate={applyUpdate} />
      {content}
    </>
  );
}

function LoginForm({ onLogin, topAction }) {
  const [rawHandle, setRawHandle] = useState("");
  const [loginKey, setLoginKey] = useState("");
  const [privateKeyInput, setPrivateKeyInput] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function onSubmit(event) {
    event.preventDefault();
    if (inFlight.current) return;
    setError("");
    const handle = rawHandle.trim().toLowerCase();
    const key = loginKey.trim();

    if (!HANDLE_RE.test(handle)) {
      setError("Enter a valid handle (3–20 characters: a-z, 0-9, _).");
      return;
    }
    if (!LOGIN_KEY_RE.test(key)) {
      setError("Enter your login key.");
      return;
    }
    if (!privateKeyInput.trim()) {
      setError("Enter your private key.");
      return;
    }

    inFlight.current = true;
    setBusy(true);
    try {
      let privateKey;
      try {
        privateKey = await importOwnerPrivateKey(privateKeyInput);
      } catch {
        setError(ERRORS.badPrivateKey);
        return;
      }

      let ownerResponse;
      try {
        ownerResponse = await fetch(`/api/owner/${encodeURIComponent(handle)}`, {
          credentials: "omit",
          cache: "no-store",
          headers: { Accept: "application/json" },
        });
      } catch {
        setError(ERRORS.network);
        return;
      }
      if (ownerResponse.status === 404) {
        setError(ERRORS.unauthorized);
        return;
      }
      if (!ownerResponse.ok) {
        setError(ERRORS.server);
        return;
      }

      let ownerInfo;
      try {
        ownerInfo = await ownerResponse.json();
      } catch {
        ownerInfo = null;
      }
      if (!ownerInfo || typeof ownerInfo.public_key !== "string") {
        setError(ERRORS.server);
        return;
      }

      let matches = false;
      try {
        matches = await privateKeyMatchesPublicKey(privateKey, ownerInfo.public_key);
      } catch {
        setError(ERRORS.keyCheck);
        return;
      }
      if (!matches) {
        setError(ERRORS.keyMismatch);
        return;
      }

      let inboxResponse;
      try {
        inboxResponse = await fetch(`/api/inbox?limit=${PAGE_LIMIT}`, {
          credentials: "omit",
          cache: "no-store",
          headers: authHeaders({ handle, loginKey: key }),
        });
      } catch {
        setError(ERRORS.network);
        return;
      }
      if (inboxResponse.status === 401) {
        setError(ERRORS.unauthorized);
        return;
      }
      if (inboxResponse.status === 429) {
        setError(ERRORS.rateLimited);
        return;
      }
      if (!inboxResponse.ok) {
        setError(ERRORS.server);
        return;
      }

      let payload;
      try {
        payload = await inboxResponse.json();
      } catch {
        payload = null;
      }
      if (!payload || !Array.isArray(payload.messages)) {
        setError(ERRORS.server);
        return;
      }

      const nextSession = {
        handle,
        loginKey: key,
        privateKey,
        publicKey: ownerInfo.public_key,
        displayName: typeof ownerInfo.display_name === "string" ? ownerInfo.display_name : handle,
      };
      try {
        await saveSession(nextSession);
      } catch {
        setError(ERRORS.noStorage);
        return;
      }
      onLogin(nextSession, payload);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const canSubmit = !busy && rawHandle.trim() && loginKey.trim() && privateKeyInput.trim();

  return (
    <Shell topAction={topAction}>
      <section className="card">
        <header className="owner-head">
          <p className="eyebrow">Owner login</p>
          <h1 className="owner-name">Open your inbox</h1>
        </header>

        <form className="form" onSubmit={onSubmit} noValidate>
          <div className="field">
            <label className="field-label" htmlFor="login-handle">
              Handle
            </label>
            <input
              id="login-handle"
              className="input"
              type="text"
              value={rawHandle}
              onChange={(event) => {
                setRawHandle(event.target.value);
                if (error) setError("");
              }}
              placeholder="alice"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              disabled={busy}
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="login-key">
              Login key
            </label>
            <input
              id="login-key"
              className="input"
              type="password"
              value={loginKey}
              onChange={(event) => {
                setLoginKey(event.target.value);
                if (error) setError("");
              }}
              placeholder="Paste your login key"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              disabled={busy}
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="private-key">
              Private key (PKCS#8 base64)
            </label>
            <textarea
              id="private-key"
              className="textarea textarea-key"
              rows={3}
              value={privateKeyInput}
              onChange={(event) => {
                setPrivateKeyInput(event.target.value);
                if (error) setError("");
              }}
              placeholder="Paste your private key"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              disabled={busy}
            />
            <p className="hint">
              Your private key stays on this device, is stored as a non-extractable key, and is never sent to
              the server.
            </p>
          </div>

          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}

          <button
            type="submit"
            className="btn btn-primary"
            disabled={!canSubmit}
            aria-busy={busy || undefined}
          >
            {busy ? (
              <>
                <span className="spinner" aria-hidden="true" />
                <span>Checking…</span>
              </>
            ) : (
              <span>Log in</span>
            )}
          </button>
        </form>

        <p className="install-storage-note">
          Opening the installed app? It may not share this browser's saved login, especially on iOS. Keep your
          recovery code handy and use{" "}
          <a className="link-btn" href="/recover">
            Recover access
          </a>{" "}
          if the app asks for your handle and keys.
        </p>

        <p className="owner-switch">
          On a new device?{" "}
          <a className="link-btn" href="/recover">
            Recover access
          </a>
        </p>
      </section>
    </Shell>
  );
}

function Inbox({
  session,
  initialPayload,
  onLogout,
  onUnauthorized,
  onSessionChange,
  topAction,
  installUi,
  installed,
  onInstall,
  onClearInstallNotice,
}) {
  const [messages, setMessages] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [viewState, setViewState] = useState("loading"); // loading | ready | error
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [confirmId, setConfirmId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [resetPhase, setResetPhase] = useState(null); // null | warning | recovery | created
  const [resetCreds, setResetCreds] = useState(null);
  const [resetSavedConfirmed, setResetSavedConfirmed] = useState(false);
  const [resetUncertain, setResetUncertainState] = useState(false);
  const [resetError, setResetError] = useState("");
  const [resetBusy, setResetBusy] = useState(false);
  const [resetNotice, setResetNotice] = useState("");
  const [storyMessage, setStoryMessage] = useState(null);
  const [linkCopied, setLinkCopied] = useState(false);
  const [linkFallback, setLinkFallback] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [logoutConfirm, setLogoutConfirm] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushNotice, setPushNotice] = useState("");
  const inFlightDelete = useRef(false);
  const refreshInFlight = useRef(false);
  const resetInFlight = useRef(false);
  const resetUncertainRef = useRef(false);
  const pushBusyRef = useRef(false);
  const linkTimer = useRef(null);
  const linkAttempt = useRef(0);
  const mounted = useRef(true);
  const menuButtonRef = useRef(null);
  const menuRef = useRef(null);
  const menuInitialFocus = useRef("first");
  const logoutCancelRef = useRef(null);
  const logoutReturnFocus = useRef(false);
  const resetWarningRef = useRef(null);
  const closeStory = useCallback(() => setStoryMessage(null), []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (linkTimer.current !== null) {
        clearTimeout(linkTimer.current);
        linkTimer.current = null;
      }
    };
  }, []);

  useEffect(() => {
    linkAttempt.current += 1;
    if (linkTimer.current !== null) {
      clearTimeout(linkTimer.current);
      linkTimer.current = null;
    }
    setLinkCopied(false);
    setLinkFallback(false);
  }, [session.handle]);

  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(event) {
      if (menuRef.current?.contains(event.target) || menuButtonRef.current?.contains(event.target)) return;
      setMenuOpen(false);
    }
    function onKeyDown(event) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const items = menuRef.current ? Array.from(menuRef.current.querySelectorAll(MENU_ITEM_SELECTOR)) : [];
    if (!items.length) return;
    const target = menuInitialFocus.current === "last" ? items[items.length - 1] : items[0];
    menuInitialFocus.current = "first";
    target.focus();
  }, [menuOpen]);

  useEffect(() => {
    if (!logoutConfirm) {
      if (logoutReturnFocus.current) {
        logoutReturnFocus.current = false;
        menuButtonRef.current?.focus();
      }
      return;
    }
    logoutCancelRef.current?.focus();
  }, [logoutConfirm]);

  useEffect(() => {
    if (!logoutConfirm) return;
    function onKeyDown(event) {
      if (event.key !== "Escape" || logoutBusy) return;
      event.preventDefault();
      logoutReturnFocus.current = true;
      setLogoutConfirm(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [logoutConfirm, logoutBusy]);

  useEffect(() => {
    if (resetPhase === "warning") resetWarningRef.current?.focus();
  }, [resetPhase]);

  useEffect(() => {
    if (resetPhase !== "warning") return;
    function onKeyDown(event) {
      if (event.key !== "Escape" || resetBusy) return;
      event.preventDefault();
      cancelReset();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [resetPhase, resetBusy]);

  useEffect(() => {
    if (!installUi.showInstructions) setInstallOpen(false);
  }, [installUi.showInstructions]);

  useEffect(() => {
    let cancelled = false;
    getExistingPushSubscription()
      .then((subscription) => {
        if (!cancelled) setPushSubscribed(Boolean(subscription));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [session.handle, menuOpen]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function loadInitial() {
      if (initialPayload) {
        const decrypted = await decryptPage(session.privateKey, initialPayload.messages);
        if (cancelled) return;
        setMessages(decrypted);
        setNextCursor(typeof initialPayload.next_cursor === "string" ? initialPayload.next_cursor : null);
        setViewState("ready");
        return;
      }

      setViewState("loading");
      setLoadError("");
      try {
        const response = await fetch(`/api/inbox?limit=${PAGE_LIMIT}`, {
          signal: controller.signal,
          credentials: "omit",
          cache: "no-store",
          headers: authHeaders(session),
        });
        if (cancelled) return;
        if (response.status === 401) {
          await onUnauthorized();
          return;
        }
        if (response.status === 429) {
          setLoadError(ERRORS.rateLimited);
          setViewState("error");
          return;
        }
        if (!response.ok) {
          setLoadError(ERRORS.server);
          setViewState("error");
          return;
        }
        const data = await response.json();
        if (!data || !Array.isArray(data.messages)) throw new Error("Invalid response");
        const decrypted = await decryptPage(session.privateKey, data.messages);
        if (cancelled) return;
        setMessages(decrypted);
        setNextCursor(typeof data.next_cursor === "string" ? data.next_cursor : null);
        setViewState("ready");
      } catch (error) {
        if (cancelled || error?.name === "AbortError") return;
        setLoadError(ERRORS.network);
        setViewState("error");
      }
    }

    loadInitial();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [session, initialPayload, onUnauthorized, reloadKey]);

  async function loadMore() {
    if (loadingMore || !nextCursor) return;
    setLoadingMore(true);
    setActionError("");
    try {
      const response = await fetch(
        `/api/inbox?limit=${PAGE_LIMIT}&cursor=${encodeURIComponent(nextCursor)}`,
        {
          credentials: "omit",
          cache: "no-store",
          headers: authHeaders(session),
        },
      );
      if (response.status === 401) {
        await onUnauthorized();
        return;
      }
      if (response.status === 429) {
        setActionError(ERRORS.rateLimited);
        return;
      }
      if (!response.ok) {
        setActionError(ERRORS.server);
        return;
      }
      const data = await response.json();
      if (!data || !Array.isArray(data.messages)) throw new Error("Invalid response");
      const decrypted = await decryptPage(session.privateKey, data.messages);
      setMessages((previous) => {
        const seen = new Set(previous.map((message) => message.id));
        return [...previous, ...decrypted.filter((message) => !seen.has(message.id))];
      });
      setNextCursor(typeof data.next_cursor === "string" ? data.next_cursor : null);
    } catch {
      setActionError(ERRORS.network);
    } finally {
      setLoadingMore(false);
    }
  }

  async function refreshMessages() {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    setRefreshing(true);
    setActionError("");
    try {
      const response = await fetch(`/api/inbox?limit=${PAGE_LIMIT}`, {
        credentials: "omit",
        cache: "no-store",
        headers: authHeaders(session),
      });
      if (!mounted.current) return;
      if (response.status === 401) {
        await onUnauthorized();
        return;
      }
      if (response.status === 429) {
        setActionError(ERRORS.rateLimited);
        return;
      }
      if (!response.ok) {
        setActionError(ERRORS.server);
        return;
      }
      const data = await response.json();
      if (!data || !Array.isArray(data.messages)) throw new Error("Invalid response");
      const decrypted = await decryptPage(session.privateKey, data.messages);
      if (!mounted.current) return;
      setMessages(decrypted);
      setNextCursor(typeof data.next_cursor === "string" ? data.next_cursor : null);
      setViewState("ready");
      setConfirmId(null);
    } catch {
      if (mounted.current) setActionError(ERRORS.network);
    } finally {
      refreshInFlight.current = false;
      if (mounted.current) setRefreshing(false);
    }
  }

  async function deleteMessage(id) {
    if (inFlightDelete.current) return;
    inFlightDelete.current = true;
    setDeletingId(id);
    setActionError("");
    try {
      const response = await fetch(`/api/inbox/${encodeURIComponent(id)}`, {
        method: "DELETE",
        credentials: "omit",
        cache: "no-store",
        headers: authHeaders(session),
      });
      if (response.status === 401) {
        setConfirmId(null);
        await onUnauthorized();
        return;
      }
      if (response.status === 429) {
        setActionError(ERRORS.rateLimited);
        return;
      }
      if (response.ok || response.status === 404) {
        setMessages((previous) => previous.filter((message) => message.id !== id));
        setConfirmId(null);
        return;
      }
      setActionError(ERRORS.server);
    } catch {
      setActionError(ERRORS.network);
    } finally {
      inFlightDelete.current = false;
      setDeletingId(null);
    }
  }

  function setResetUncertain(value) {
    resetUncertainRef.current = value;
    setResetUncertainState(value);
  }

  function startReset() {
    if (resetBusy) return;
    setInstallOpen(false);
    setResetNotice("");
    setResetError("");
    setResetCreds(null);
    setResetSavedConfirmed(false);
    setResetUncertain(false);
    setResetPhase("warning");
  }

  function startResetFromMenu() {
    setMenuOpen(false);
    startReset();
  }

  function openLogoutConfirm() {
    setMenuOpen(false);
    setInstallOpen(false);
    setLogoutConfirm(true);
  }

  function handleInstallMenuItem() {
    setMenuOpen(false);
    if (installUi.directPrompt) {
      onInstall();
      return;
    }
    onClearInstallNotice();
    setInstallOpen(true);
  }

  function closeInstallPanel() {
    setInstallOpen(false);
  }

  async function togglePushNotifications() {
    if (pushBusyRef.current) return;
    setPushNotice("");
    if (pushSubscribed) {
      pushBusyRef.current = true;
      setPushBusy(true);
      try {
        await unsubscribeFromPush({ handle: session.handle, loginKey: session.loginKey });
        if (mounted.current) setPushSubscribed(false);
      } catch {
        if (mounted.current) setPushNotice("Couldn't turn off notifications. Try again.");
      } finally {
        pushBusyRef.current = false;
        if (mounted.current) setPushBusy(false);
      }
      return;
    }

    const currentGuidance = getPushGuidance({
      supported: isPushSupported(),
      permission: getNotificationPermission(),
      inAppBrowser: isInAppBrowser(navigator.userAgent),
      ios: isIos(),
      standalone: installed,
      configured: isPushConfigured(),
      subscribed: false,
    });
    if (!currentGuidance.canSubscribe) {
      setPushNotice(currentGuidance.message);
      return;
    }

    pushBusyRef.current = true;
    setPushBusy(true);
    try {
      const result = await subscribeToPush({ handle: session.handle, loginKey: session.loginKey });
      if (!mounted.current) return;
      if (result.ok) {
        setPushSubscribed(true);
        setPushNotice("");
      } else if (result.reason === "unauthorized") {
        setPushSubscribed(false);
        await onUnauthorized();
      } else {
        setPushSubscribed(false);
        const messageByReason = {
          denied: "Notifications are blocked. Allow them for Gecret in your browser settings.",
          "not-granted": "Permission wasn't granted. Tap Enable notifications to try again.",
          unsupported: "This browser doesn't support notifications.",
          unavailable: "Notifications aren't configured right now.",
        };
        setPushNotice(
          messageByReason[result.reason] ||
            "Couldn't turn on notifications. Check your connection and try again.",
        );
      }
    } finally {
      pushBusyRef.current = false;
      if (mounted.current) setPushBusy(false);
    }
  }

  function cancelLogout() {
    if (logoutBusy) return;
    logoutReturnFocus.current = true;
    setLogoutConfirm(false);
  }

  async function confirmLogout() {
    if (logoutBusy) return;
    setLogoutBusy(true);
    try {
      await onLogout(session);
    } finally {
      if (mounted.current) setLogoutBusy(false);
    }
  }

  function handleMenuButtonKeyDown(event) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = menuRef.current ? Array.from(menuRef.current.querySelectorAll(MENU_ITEM_SELECTOR)) : [];
    if (menuOpen && items.length) {
      event.preventDefault();
      const target = event.key === "ArrowUp" ? items[items.length - 1] : items[0];
      target.focus();
      return;
    }
    if (!menuOpen) {
      event.preventDefault();
      menuInitialFocus.current = event.key === "ArrowUp" ? "last" : "first";
      setMenuOpen(true);
    }
  }

  function handleMenuKeyDown(event) {
    if (event.key === "Tab") {
      setMenuOpen(false);
      return;
    }
    const items = menuRef.current ? Array.from(menuRef.current.querySelectorAll(MENU_ITEM_SELECTOR)) : [];
    if (!items.length) return;
    const currentIndex = items.indexOf(document.activeElement);
    let nextIndex = null;
    if (event.key === "ArrowDown") {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
    } else if (event.key === "ArrowUp") {
      nextIndex = currentIndex < 0 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = items.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    items[nextIndex].focus();
  }

  function cancelReset() {
    if (resetBusy || resetUncertainRef.current) return;
    setResetPhase(null);
    setResetCreds(null);
    setResetError("");
    setResetSavedConfirmed(false);
    setResetUncertain(false);
  }

  async function generateResetKeys() {
    if (resetInFlight.current) return;
    resetInFlight.current = true;
    setResetBusy(true);
    setResetError("");
    try {
      const nextCreds = await generateOwnerCredentials();
      setResetCreds(nextCreds);
      setResetSavedConfirmed(false);
      setResetUncertain(false);
      setResetPhase("recovery");
    } catch {
      setResetError(ERRORS.resetKeyGen);
    } finally {
      resetInFlight.current = false;
      setResetBusy(false);
    }
  }

  async function verifyNewResetKey(creds) {
    try {
      const response = await checkLoginKey(session.handle, creds.loginKey);
      if (response.ok) return "applied";
      if (response.status === 401) return "not_applied";
      if (response.status === 429) return "rate_limited";
      return "uncertain";
    } catch {
      return "uncertain";
    }
  }

  function handleResetUncertain(outcome) {
    setResetUncertain(true);
    if (outcome === "rate_limited") {
      setResetError(ERRORS.rateLimited);
    } else if (outcome === "not_applied") {
      setResetError(ERRORS.resetUnconfirmed);
    } else {
      setResetError(ERRORS.resetNetworkUnconfirmed);
    }
  }

  async function finishReset(creds) {
    setResetUncertain(false);
    // The Worker reset already deleted this owner's server-side subscriptions; also
    // remove this device's browser subscription so alerts cannot continue.
    await removeLocalPushSubscription().catch(() => {});
    setPushSubscribed(false);
    setPushNotice("");
    const nextSession = {
      ...session,
      loginKey: creds.loginKey,
      privateKey: creds.privateKey,
      publicKey: creds.publicKey,
    };
    try {
      await saveSession(nextSession);
    } catch {
      try {
        await clearSession();
      } catch {
        // Best effort: the page will show the new recovery code for /recover.
      }
      setResetError(ERRORS.resetStorage);
      setResetPhase("created");
      return;
    }
    setMessages([]);
    setNextCursor(null);
    setViewState("ready");
    setConfirmId(null);
    setResetPhase(null);
    setResetCreds(null);
    setResetSavedConfirmed(false);
    setResetError("");
    setResetNotice("Keys reset. Your old messages were deleted and notifications were turned off.");
    onSessionChange(nextSession);
  }

  async function submitReset(event) {
    event.preventDefault();
    if (resetInFlight.current || !resetCreds) return;
    if (!resetSavedConfirmed) {
      setResetError("Confirm that you saved your new handle and recovery code first.");
      return;
    }

    resetInFlight.current = true;
    setResetBusy(true);
    setResetError("");
    const creds = resetCreds;

    try {
      // After a lost response, never generate fresh keys again: first ask the server
      // whether the new login key is already active.
      if (resetUncertainRef.current) {
        const outcome = await verifyNewResetKey(creds);
        if (outcome === "applied") {
          await finishReset(creds);
          return;
        }
        if (outcome !== "not_applied") {
          handleResetUncertain(outcome);
          return;
        }
        setResetUncertain(false);
      }

      let response;
      try {
        response = await fetch("/api/inbox/reset", {
          method: "POST",
          credentials: "omit",
          cache: "no-store",
          headers: {
            ...authHeaders(session),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            public_key: creds.publicKey,
            login_key_hash: creds.loginKeyHash,
          }),
        });
      } catch {
        const outcome = await verifyNewResetKey(creds);
        if (outcome === "applied") {
          await finishReset(creds);
          return;
        }
        handleResetUncertain(outcome);
        return;
      }

      if (response.ok) {
        await finishReset(creds);
        return;
      }

      if (response.status === 401) {
        const outcome = await verifyNewResetKey(creds);
        if (outcome === "applied") {
          await finishReset(creds);
          return;
        }
        await onUnauthorized();
        return;
      }

      if (response.status === 429) {
        setResetError(ERRORS.rateLimited);
        return;
      }

      if (response.status >= 500) {
        const outcome = await verifyNewResetKey(creds);
        if (outcome === "applied") {
          await finishReset(creds);
          return;
        }
        handleResetUncertain(outcome);
        return;
      }

      setResetError(ERRORS.resetServer);
    } finally {
      resetInFlight.current = false;
      setResetBusy(false);
    }
  }

  async function copySendLink() {
    const attempt = ++linkAttempt.current;
    if (linkTimer.current !== null) {
      clearTimeout(linkTimer.current);
      linkTimer.current = null;
    }
    setLinkCopied(false);
    setLinkFallback(false);
    const link = buildSendLink(window.location.origin, session.handle);

    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(link);
      if (!mounted.current || attempt !== linkAttempt.current) return;
      setLinkCopied(true);
      linkTimer.current = window.setTimeout(() => {
        linkTimer.current = null;
        if (mounted.current) setLinkCopied(false);
      }, 2000);
    } catch {
      if (!mounted.current || attempt !== linkAttempt.current) return;
      setLinkFallback(true);
    }
  }

  const empty = viewState === "ready" && messages.length === 0;
  const sendLink = buildSendLink(window.location.origin, session.handle);
  const menuDisabled = resetPhase !== null || resetBusy || logoutConfirm || logoutBusy;
  const guidance = installUi.guidance;
  const chromeIntentUrl =
    guidance.mode === "in-app" && guidance.openInChrome
      ? buildChromeIntentUrl(window.location.href)
      : null;
  const pushGuidance = getPushGuidance({
    supported: isPushSupported(),
    permission: getNotificationPermission(),
    inAppBrowser: isInAppBrowser(navigator.userAgent),
    ios: isIos(),
    standalone: installed,
    configured: isPushConfigured(),
    subscribed: pushSubscribed,
  });
  const pushMessage = pushNotice || pushGuidance.message;

  return (
    <Shell topAction={topAction} className="page-inbox">
      <section className="card inbox">
        <header className="inbox-head">
          <div className="inbox-identity">
            <p className="eyebrow">Owner inbox</p>
            <h1 className="owner-name">{session.displayName}</h1>
            <p className="inbox-handle">@{session.handle}</p>
          </div>
          <div className="inbox-actions">
            {resetPhase !== "created" && viewState === "ready" ? (
              <button
                type="button"
                className="inbox-refresh"
                onClick={refreshMessages}
                disabled={refreshing}
                aria-busy={refreshing || undefined}
                aria-label="Refresh messages"
              >
                <svg
                  className={`inbox-refresh-icon${refreshing ? " is-spinning" : ""}`}
                  viewBox="0 0 24 24"
                  width="22"
                  height="22"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path d="M20 11a8.1 8.1 0 0 0-15.5-2" />
                  <path d="M4 4v5h5" />
                  <path d="M4 13a8.1 8.1 0 0 0 15.5 2" />
                  <path d="M20 20v-5h-5" />
                </svg>
              </button>
            ) : null}
            <div className="inbox-menu">
              <button
                ref={menuButtonRef}
                type="button"
                className="inbox-menu-btn"
                aria-label="Settings"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-controls="inbox-settings-menu"
                onClick={() => setMenuOpen((open) => !open)}
                onKeyDown={handleMenuButtonKeyDown}
                disabled={menuDisabled}
              >
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>
              </button>
              {menuOpen ? (
                <div
                  ref={menuRef}
                  id="inbox-settings-menu"
                  className="inbox-menu-dropdown"
                  role="menu"
                  aria-label="Settings"
                  onKeyDown={handleMenuKeyDown}
                >
                  {installUi.showMenuInstall ? (
                    <>
                      <button
                        type="button"
                        role="menuitem"
                        className="inbox-menu-item"
                        onClick={handleInstallMenuItem}
                      >
                        Install app
                      </button>
                      <div className="inbox-menu-sep" role="separator" />
                    </>
                  ) : null}
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={pushSubscribed}
                    className="inbox-menu-item inbox-menu-toggle"
                    onClick={togglePushNotifications}
                    disabled={pushBusy}
                    aria-busy={pushBusy || undefined}
                  >
                    <span>Enable notifications</span>
                    <span
                      className={`toggle-switch${pushSubscribed ? " is-on" : ""}`}
                      aria-hidden="true"
                    >
                      <span className="toggle-knob" />
                    </span>
                  </button>
                  {pushMessage ? (
                    <p className="inbox-menu-note" role="status">
                      {pushMessage}
                    </p>
                  ) : null}
                  
                  <div className="inbox-menu-sep" role="separator" />
                  <button
                    type="button"
                    role="menuitem"
                    className="inbox-menu-item"
                    onClick={openLogoutConfirm}
                  >
                    Log out
                  </button>
                  <div className="inbox-menu-sep" role="separator" />
                  <button
                    type="button"
                    role="menuitem"
                    className="inbox-menu-item is-danger"
                    onClick={startResetFromMenu}
                  >
                    Reset my keys
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </header>

        <div className="inbox-share">
          <button
            type="button"
            className={`btn btn-secondary inbox-copy-link${linkCopied ? " is-copied" : ""}`}
            onClick={copySendLink}
          >
            {linkCopied ? "Copied!" : "Copy my link"}
          </button>
          <span className="sr-only" role="status" aria-live="polite">
            {linkCopied ? "Link copied to clipboard." : ""}
          </span>
          {linkFallback ? (
            <div className="inbox-link-fallback">
              <label className="field-label" htmlFor="inbox-send-link">
                Your send link
              </label>
              <input
                id="inbox-send-link"
                className="input inbox-link-input"
                type="text"
                value={sendLink}
                readOnly
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                onFocus={(event) => event.currentTarget.select()}
                onClick={(event) => event.currentTarget.select()}
              />
              <p className="hint" role="alert">
                Couldn't copy automatically. Select the link and copy it manually.
              </p>
            </div>
          ) : null}
        </div>

        {logoutConfirm ? (
          <section
            className="logout-panel"
            role="alertdialog"
            aria-labelledby="logout-confirm-title"
            aria-describedby="logout-confirm-desc"
          >
            <h2 className="reset-title" id="logout-confirm-title">
              Log out?
            </h2>
            <p className="logout-text" id="logout-confirm-desc">
              You'll need your handle and recovery code to log in again.
            </p>
            <div className="reset-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={confirmLogout}
                disabled={logoutBusy}
                aria-busy={logoutBusy || undefined}
              >
                {logoutBusy ? (
                  <>
                    <span className="spinner" aria-hidden="true" />
                    <span>Logging out…</span>
                  </>
                ) : (
                  <span>Log out</span>
                )}
              </button>
              <button
                ref={logoutCancelRef}
                type="button"
                className="btn btn-secondary"
                onClick={cancelLogout}
                disabled={logoutBusy}
              >
                Cancel
              </button>
            </div>
          </section>
        ) : null}

        {installOpen && installUi.showInstructions ? (
          <section className="install-panel" aria-labelledby="install-panel-title">
            <div className="install-panel-head">
              <h2 className="install-title" id="install-panel-title">
                {guidance.title}
              </h2>
              <button
                type="button"
                className="install-close"
                onClick={closeInstallPanel}
                aria-label="Close install panel"
              >
                ×
              </button>
            </div>
            <p className="install-text">{guidance.summary}</p>
            {guidance.steps.length ? (
              <ol className="install-steps">
                {guidance.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            ) : null}
            {chromeIntentUrl ? (
              <a className="btn btn-primary" href={chromeIntentUrl}>
                Open in Chrome
              </a>
            ) : null}
            <p className="install-note">
              An installed app may not share this browser's saved login, especially on iOS. If it asks for
              your handle and keys, use your recovery code with Recover access.
            </p>
          </section>
        ) : null}

        {resetNotice ? (
          <p className="form-success" role="status">
            {resetNotice}
          </p>
        ) : null}

        {resetPhase === "warning" ? (
          <section
            ref={resetWarningRef}
            className="reset-panel"
            role="alertdialog"
            aria-labelledby="reset-warning-title"
            tabIndex={-1}
          >
            <h2 className="reset-title" id="reset-warning-title">
              Reset my keys?
            </h2>
            <p className="reset-text">
              This generates a new keypair, login key and recovery code in your browser.{" "}
              <strong>All existing messages will become unreadable and will be permanently deleted.</strong>{" "}
              Your current login and recovery code will stop working. This cannot be undone.
            </p>
            {resetError ? (
              <p className="form-error" role="alert">
                {resetError}
              </p>
            ) : null}
            <div className="reset-actions">
              <button
                type="button"
                className="btn btn-danger"
                onClick={generateResetKeys}
                disabled={resetBusy}
                aria-busy={resetBusy || undefined}
              >
                {resetBusy ? (
                  <>
                    <span className="spinner" aria-hidden="true" />
                    <span>Generating…</span>
                  </>
                ) : (
                  <span>Continue</span>
                )}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={cancelReset}
                disabled={resetBusy}
              >
                Cancel
              </button>
            </div>
          </section>
        ) : null}

        {resetPhase === "recovery" && resetCreds ? (
          <form className="form reset-panel" onSubmit={submitReset} noValidate>
            <h2 className="reset-title">Save your new recovery details</h2>
            <RecoveryDetails handle={session.handle} recoveryCode={resetCreds.recoveryCode} />
            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={resetSavedConfirmed}
                onChange={(event) => {
                  setResetSavedConfirmed(event.target.checked);
                  if (resetError && event.target.checked) setResetError("");
                }}
                disabled={resetBusy}
              />
              <span>I saved my handle and new recovery code somewhere safe.</span>
            </label>
            {resetError ? (
              <p className="form-error" role="alert">
                {resetError}
              </p>
            ) : null}
            <div className="reset-actions">
              <button
                type="submit"
                className="btn btn-danger"
                disabled={resetBusy || !resetSavedConfirmed}
                aria-busy={resetBusy || undefined}
              >
                {resetBusy ? (
                  <>
                    <span className="spinner" aria-hidden="true" />
                    <span>Resetting…</span>
                  </>
                ) : (
                  <span>Reset keys and delete messages</span>
                )}
              </button>
              {!resetUncertain ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={cancelReset}
                  disabled={resetBusy}
                >
                  Cancel
                </button>
              ) : null}
            </div>
          </form>
        ) : null}

        {resetPhase === "created" && resetCreds ? (
          <section className="reset-panel">
            <h2 className="reset-title">New keys created</h2>
            {resetError ? (
              <p className="form-error" role="alert">
                {resetError}
              </p>
            ) : null}
            <RecoveryDetails handle={session.handle} recoveryCode={resetCreds.recoveryCode} />
            <a className="btn btn-primary" href="/recover">
              Go to Recover
            </a>
          </section>
        ) : null}

        {actionError ? (
          <p className="form-error" role="alert">
            {actionError}
          </p>
        ) : null}

        {resetPhase === "created" ? null : viewState === "loading" ? (
          <div className="inbox-state" aria-busy="true">
            <span className="spinner" aria-hidden="true" />
            <p className="status-body">Loading your messages…</p>
          </div>
        ) : null}

        {resetPhase !== "created" && viewState === "error" ? (
          <div className="inbox-state">
            <p className="status-body">{loadError}</p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setReloadKey((key) => key + 1)}
            >
              Try again
            </button>
          </div>
        ) : null}

        {resetPhase !== "created" && viewState === "ready" ? (
          <>
            {empty ? (
              <div className="inbox-state">
                <p className="inbox-empty-title">No messages yet</p>
                <p className="status-body">
                  When someone sends you an anonymous message, it will appear here.
                </p>
              </div>
            ) : (
              <div className="message-list">
                {messages.map((message, index) => (
                  <article
                    className={`message-card tone-${MESSAGE_CARD_TONES[index % MESSAGE_CARD_TONES.length]}${isShortMessage(message) ? " is-short" : ""}`}
                    key={message.id}
                  >
                    <div className="message-body">
                      {message.status === "ok" ? (
                        message.text
                      ) : (
                        <span className="message-failed">Couldn't decrypt this message.</span>
                      )}
                    </div>
                    <footer className="message-foot">
                      <time
                        className="message-day"
                        dateTime={message.created_at || message.day}
                      >
                        {formatMessageDateTime(message.created_at, message.day)}
                      </time>
                      {confirmId === message.id ? (
                        <div className="message-confirm" role="group" aria-label="Confirm delete">
                          <span className="confirm-label">Delete this message?</span>
                          <button
                            type="button"
                            className="btn btn-danger btn-small"
                            onClick={() => deleteMessage(message.id)}
                            disabled={deletingId === message.id}
                          >
                            {deletingId === message.id ? "Deleting…" : "Delete"}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-small"
                            onClick={() => setConfirmId(null)}
                            disabled={deletingId === message.id}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="message-actions">
                          {message.status === "ok" ? (
                            <button
                              type="button"
                              className="btn btn-primary message-story"
                              onClick={() => {
                                setActionError("");
                                setConfirmId(null);
                                setStoryMessage(message);
                              }}
                            >
                              Share as story
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="message-delete"
                            onClick={() => {
                              setActionError("");
                              setConfirmId(message.id);
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      )}
                    </footer>
                  </article>
                ))}
              </div>
            )}

            {nextCursor ? (
              <button
                type="button"
                className="btn btn-secondary inbox-more"
                onClick={loadMore}
                disabled={loadingMore}
                aria-busy={loadingMore || undefined}
              >
                {loadingMore ? (
                  <>
                    <span className="spinner" aria-hidden="true" />
                    <span>Loading…</span>
                  </>
                ) : (
                  <span>Load older messages</span>
                )}
              </button>
            ) : null}
          </>
        ) : null}
      </section>

      {storyMessage ? (
        <Suspense
          fallback={
            <div className="story-modal-backdrop" role="status" aria-live="polite">
              <div className="story-modal story-modal-loading">
                <span className="spinner" aria-hidden="true" />
                <span>Loading story editor…</span>
              </div>
            </div>
          }
        >
          <StoryCardExport message={storyMessage.text} handle={session.handle} onClose={closeStory} />
        </Suspense>
      ) : null}
    </Shell>
  );
}
