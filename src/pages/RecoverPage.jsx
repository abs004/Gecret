import { useEffect, useRef, useState } from "react";
import Shell from "../components/Shell.jsx";
import { checkLoginKey } from "../lib/ownerApi.js";
import { recoverOwnerCredentials } from "../lib/recovery.js";
import { saveSession } from "../lib/session.js";

const HANDLE_RE = /^[a-z0-9_]{3,20}$/;

const ERRORS = {
  invalidInput: "Enter a valid handle (3–20 characters: a-z, 0-9, _).",
  invalidRecovery: "That handle and recovery code don't match.",
  network: "Couldn't reach the server. Check your connection and try again.",
  rateLimited: "Too many attempts. Please try again later.",
  server: "Something went wrong on our side. Please try again in a moment.",
  noStorage: "Couldn't save your login on this device. Private browsing may block storage.",
};

export default function RecoverPage() {
  const [rawHandle, setRawHandle] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    document.title = "Recover access · Gecret";
  }, []);

  async function onSubmit(event) {
    event.preventDefault();
    if (inFlight.current) return;
    setError("");
    const handle = rawHandle.trim().toLowerCase();
    const code = recoveryCode.trim();
    if (!HANDLE_RE.test(handle)) {
      setError(ERRORS.invalidInput);
      return;
    }
    if (!code) {
      setError(ERRORS.invalidRecovery);
      return;
    }

    inFlight.current = true;
    setBusy(true);
    try {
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
        setError(ERRORS.invalidRecovery);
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

      let recovered;
      try {
        recovered = await recoverOwnerCredentials(code, ownerInfo.public_key);
      } catch {
        setError(ERRORS.invalidRecovery);
        return;
      }

      let inboxResponse;
      try {
        inboxResponse = await checkLoginKey(handle, recovered.loginKey);
      } catch {
        setError(ERRORS.network);
        return;
      }
      if (inboxResponse.status === 401) {
        setError(ERRORS.invalidRecovery);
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

      const nextSession = {
        handle,
        loginKey: recovered.loginKey,
        privateKey: recovered.privateKey,
        publicKey: ownerInfo.public_key,
        displayName: typeof ownerInfo.display_name === "string" ? ownerInfo.display_name : handle,
      };
      try {
        await saveSession(nextSession);
      } catch {
        setError(ERRORS.noStorage);
        return;
      }
      window.location.assign("/inbox");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const canSubmit = !busy && rawHandle.trim() && recoveryCode.trim();

  return (
    <Shell>
      <section className="card">
        <header className="owner-head">
          <p className="eyebrow">Owner recovery</p>
          <h1 className="owner-name">Restore your inbox</h1>
        </header>

        <p className="hint recover-intro">
          Enter your handle and the recovery code you saved when you set up your inbox. The recovery
          code stays in this browser and is never sent to the server.
        </p>

        <form className="form" onSubmit={onSubmit} noValidate>
          <div className="field">
            <label className="field-label" htmlFor="recover-handle">
              Handle
            </label>
            <input
              id="recover-handle"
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
            <label className="field-label" htmlFor="recover-code">
              Recovery code
            </label>
            <textarea
              id="recover-code"
              className="textarea textarea-key"
              rows={3}
              value={recoveryCode}
              onChange={(event) => {
                setRecoveryCode(event.target.value);
                if (error) setError("");
              }}
              placeholder="gr1.…"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              disabled={busy}
            />
            <p className="hint">
              It starts with gr1. and was shown once when you set up or reset your keys. If you reset
              your keys, use the newest recovery code.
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
              <span>Recover access</span>
            )}
          </button>
        </form>

        <p className="owner-switch">
          <a className="link-btn" href="/inbox">
            Back to login
          </a>
        </p>
      </section>
    </Shell>
  );
}
