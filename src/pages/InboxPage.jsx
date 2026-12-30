import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import RecoveryDetails from "../components/RecoveryDetails.jsx";
import Shell from "../components/Shell.jsx";
import { decryptWith } from "../lib/crypto.js";
import { checkLoginKey, ownerAuthHeaders } from "../lib/ownerApi.js";
import { importOwnerPrivateKey, privateKeyMatchesPublicKey } from "../lib/ownerKey.js";
import { generateOwnerCredentials } from "../lib/recovery.js";
import { clearSession, loadSession, saveSession } from "../lib/session.js";

const HANDLE_RE = /^[a-z0-9_]{3,20}$/;
const LOGIN_KEY_RE = /^[A-Za-z0-9_-]{1,256}$/;
const PAGE_LIMIT = 20;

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

export default function InboxPage() {
  const [phase, setPhase] = useState("loading"); // loading | loggedOut | loggedIn
  const [session, setSession] = useState(null);
  const [initialPayload, setInitialPayload] = useState(null);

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

  const handleLogout = useCallback(async () => {
    await clearSession();
    setSession(null);
    setInitialPayload(null);
    setPhase("loggedOut");
  }, []);

  // A 401 on an authenticated inbox request means the saved key is stale (for example
  // another device reset the keys). Drop it and go straight to recovery.
  const handleUnauthorized = useCallback(async () => {
    try {
      await clearSession();
    } catch {
      // Best effort: navigation to /recover still removes this page from use.
    }
    window.location.assign("/recover");
  }, []);

  if (phase === "loading") {
    return (
      <Shell>
        <section className="card status" aria-busy="true">
          <span className="spinner" aria-hidden="true" />
          <p className="status-body">Loading…</p>
        </section>
      </Shell>
    );
  }

  if (phase === "loggedIn" && session) {
    return (
      <Inbox
        session={session}
        initialPayload={initialPayload}
        onLogout={handleLogout}
        onUnauthorized={handleUnauthorized}
        onSessionChange={handleSessionChange}
      />
    );
  }

  return <LoginForm onLogin={handleLogin} />;
}

function LoginForm({ onLogin }) {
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
    <Shell>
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

function Inbox({ session, initialPayload, onLogout, onUnauthorized, onSessionChange }) {
  const [messages, setMessages] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [viewState, setViewState] = useState("loading"); // loading | ready | error
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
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
  const inFlightDelete = useRef(false);
  const resetInFlight = useRef(false);
  const resetUncertainRef = useRef(false);
  const closeStory = useCallback(() => setStoryMessage(null), []);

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
    setResetNotice("");
    setResetError("");
    setResetCreds(null);
    setResetSavedConfirmed(false);
    setResetUncertain(false);
    setResetPhase("warning");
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
    setResetNotice("Keys reset. Your old messages were deleted.");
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

  const empty = viewState === "ready" && messages.length === 0;

  return (
    <Shell>
      <section className="card inbox">
        <header className="inbox-head">
          <div className="inbox-identity">
            <p className="eyebrow">Owner inbox</p>
            <h1 className="owner-name">{session.displayName}</h1>
            <p className="inbox-handle">@{session.handle}</p>
          </div>
          <div className="inbox-head-actions">
            <button
              type="button"
              className="btn btn-secondary btn-small inbox-logout"
              onClick={onLogout}
              disabled={resetPhase !== null || resetBusy}
            >
              Log out
            </button>
            <button
              type="button"
              className="link-btn inbox-reset"
              onClick={startReset}
              disabled={resetPhase !== null || resetBusy}
            >
              Reset my keys
            </button>
          </div>
        </header>

        {resetNotice ? (
          <p className="form-success" role="status">
            {resetNotice}
          </p>
        ) : null}

        {resetPhase === "warning" ? (
          <section className="reset-panel" role="alertdialog" aria-labelledby="reset-warning-title">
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
                {messages.map((message) => (
                  <article className="message-card" key={message.id}>
                    <div className="message-body">
                      {message.status === "ok" ? (
                        message.text
                      ) : (
                        <span className="message-failed">Couldn't decrypt this message.</span>
                      )}
                    </div>
                    <footer className="message-foot">
                      <span className="message-day">{message.day}</span>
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
                              className="link-btn message-story"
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
                            className="link-btn message-delete"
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
