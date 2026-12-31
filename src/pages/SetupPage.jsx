import { useEffect, useRef, useState } from "react";
import RecoveryDetails from "../components/RecoveryDetails.jsx";
import Shell from "../components/Shell.jsx";
import { isInAppBrowser } from "../lib/browser.js";
import { checkLoginKey } from "../lib/ownerApi.js";
import { generateOwnerCredentials } from "../lib/recovery.js";
import { saveSession } from "../lib/session.js";

const HANDLE_RE = /^[a-z0-9_]{3,20}$/;
const INVITE_CODE_RE = /^[A-Za-z0-9_-]{32,128}$/;

const ERRORS = {
  invalidDetails: "Check the fields above and try again.",
  handle: "Enter a valid handle (3–20 characters: a-z, 0-9, _).",
  displayName: "Enter a display name (60 characters or fewer).",
  blurb: "Keep the blurb to 200 characters or fewer.",
  control: "Control characters aren't allowed in your name or blurb.",
  keyGen: "Couldn't generate your keys in this browser. Try opening this page in Chrome.",
  handleTaken:
    "That handle is already taken. Pick another handle below. Your keys and recovery code stay the same — remember to update the handle you saved.",
  inviteInvalid: "This setup link has already been used or has expired. Ask for a new invite.",
  rateLimited: "Too many attempts. Please wait a bit and try again.",
  server: "Something went wrong on our side. Your keys and recovery code are still here — try again.",
  networkUnconfirmed:
    "Couldn't reach the server to confirm. Your keys and recovery code are still here — keep this page open and try again.",
  storage:
    "Your inbox was created, but this browser couldn't save your login. Save your recovery code and use Recover on the login page.",
};

// Read the invite from the fragment once, then immediately remove it from the address bar.
// Module-level cache keeps React StrictMode's double render from clearing it before the
// second read.
let captured = null;
let linkCopied = false;

function captureInvite() {
  if (captured) return captured;
  const rawHash = window.location.hash.startsWith("#")
    ? window.location.hash.slice(1)
    : window.location.hash;
  const inviteCode = INVITE_CODE_RE.test(rawHash) ? rawHash : "";
  const setupLink = inviteCode ? `${window.location.origin}/setup#${inviteCode}` : "";
  if (window.location.hash) {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
  captured = { inviteCode, setupLink };
  return captured;
}

function validateDetails(rawHandle, rawDisplayName, rawBlurb) {
  const handle = rawHandle.trim().toLowerCase();
  const displayName = rawDisplayName.trim();
  const blurb = rawBlurb.trim();
  if (!HANDLE_RE.test(handle)) return { error: ERRORS.handle };
  if (!displayName || displayName.length > 60) return { error: ERRORS.displayName };
  if (blurb.length > 200) return { error: ERRORS.blurb };
  if (/[\u0000-\u001f\u007f]/.test(displayName + blurb)) return { error: ERRORS.control };
  return { handle, displayName, blurb };
}

export default function SetupPage() {
  const [invite] = useState(captureInvite);
  const [inApp] = useState(() => isInAppBrowser(typeof navigator === "undefined" ? "" : navigator.userAgent));
  const [phase, setPhase] = useState(invite.inviteCode ? "form" : "missing"); // form | recovery | created | missing
  const [rawHandle, setRawHandle] = useState("");
  const [rawDisplayName, setRawDisplayName] = useState("");
  const [rawBlurb, setRawBlurb] = useState("");
  const [handle, setHandle] = useState("");
  const [originalHandle, setOriginalHandle] = useState("");
  const [details, setDetails] = useState(null);
  const [credentials, setCredentials] = useState(null);
  const [editingHandle, setEditingHandle] = useState(false);
  const [savedConfirmed, setSavedConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copiedLink, setCopiedLink] = useState(linkCopied);
  const [linkCopyError, setLinkCopyError] = useState(false);
  const inFlight = useRef(false);
  const uncertain = useRef(false);

  useEffect(() => {
    document.title = "Set up · Gecret";
  }, []);

  async function copySetupLink() {
    setLinkCopyError(false);
    try {
      if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(invite.setupLink);
      linkCopied = true;
      setCopiedLink(true);
    } catch {
      setLinkCopyError(true);
    }
  }

  async function generateKeys(event) {
    event.preventDefault();
    if (inFlight.current) return;
    setError("");
    const parsed = validateDetails(rawHandle, rawDisplayName, rawBlurb);
    if (parsed.error) {
      setError(parsed.error);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    try {
      const nextCredentials = await generateOwnerCredentials();
      setCredentials(nextCredentials);
      setDetails({ displayName: parsed.displayName, blurb: parsed.blurb });
      setHandle(parsed.handle);
      setOriginalHandle(parsed.handle);
      setEditingHandle(false);
      setSavedConfirmed(false);
      uncertain.current = false;
      setPhase("recovery");
    } catch {
      setError(ERRORS.keyGen);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function verifyNewLoginKey(candidateHandle) {
    try {
      const response = await checkLoginKey(candidateHandle, credentials.loginKey);
      if (response.ok) return "applied";
      if (response.status === 401) return "not_applied";
      if (response.status === 429) return "rate_limited";
      return "uncertain";
    } catch {
      return "uncertain";
    }
  }

  async function finishSetup(candidateHandle) {
    uncertain.current = false;
    const nextSession = {
      handle: candidateHandle,
      loginKey: credentials.loginKey,
      privateKey: credentials.privateKey,
      publicKey: credentials.publicKey,
      displayName: details.displayName,
    };
    try {
      await saveSession(nextSession);
    } catch {
      setError(ERRORS.storage);
      setPhase("created");
      return;
    }
    window.location.assign("/inbox");
  }

  async function handleUncertainResult(outcome) {
    if (outcome === "applied") return "applied";
    if (outcome === "rate_limited") {
      uncertain.current = true;
      setError(ERRORS.rateLimited);
      return "stopped";
    }
    uncertain.current = true;
    setError(ERRORS.networkUnconfirmed);
    return "stopped";
  }

  async function submitSetup(event) {
    event.preventDefault();
    if (inFlight.current || !credentials) return;
    if (!savedConfirmed) {
      setError("Confirm that you saved your handle and recovery code first.");
      return;
    }
    const parsedHandle = handle.trim().toLowerCase();
    if (!HANDLE_RE.test(parsedHandle)) {
      setError(ERRORS.handle);
      return;
    }

    inFlight.current = true;
    setBusy(true);
    setError("");
    const candidateHandle = parsedHandle;
    setHandle(candidateHandle);

    try {
      // After a lost response, find out whether the previous attempt already succeeded
      // before sending anything again. Never regenerate keys here.
      if (uncertain.current) {
        const outcome = await verifyNewLoginKey(candidateHandle);
        if (outcome === "applied") {
          await finishSetup(candidateHandle);
          return;
        }
        if (outcome !== "not_applied") {
          await handleUncertainResult(outcome);
          return;
        }
        uncertain.current = false;
      }

      let response;
      try {
        response = await fetch("/api/setup", {
          method: "POST",
          credentials: "omit",
          cache: "no-store",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            invite_code: invite.inviteCode,
            handle: candidateHandle,
            display_name: details.displayName,
            blurb: details.blurb,
            public_key: credentials.publicKey,
            login_key_hash: credentials.loginKeyHash,
          }),
        });
      } catch {
        const outcome = await verifyNewLoginKey(candidateHandle);
        if (outcome === "applied") {
          await finishSetup(candidateHandle);
          return;
        }
        await handleUncertainResult(outcome);
        return;
      }

      if (response.ok) {
        await finishSetup(candidateHandle);
        return;
      }

      let code = "";
      try {
        code = (await response.json()).error || "";
      } catch {
        // Fall back to the HTTP status below.
      }

      if (response.status === 409 || code === "handle_taken") {
        // If an earlier uncertain attempt actually created this handle, recognise it.
        if (uncertain.current) {
          const outcome = await verifyNewLoginKey(candidateHandle);
          if (outcome === "applied") {
            await finishSetup(candidateHandle);
            return;
          }
        }
        setEditingHandle(true);
        setSavedConfirmed(false);
        setError(ERRORS.handleTaken);
        return;
      }

      if (response.status === 410 || code === "invite_invalid") {
        if (uncertain.current) {
          const outcome = await verifyNewLoginKey(candidateHandle);
          if (outcome === "applied") {
            await finishSetup(candidateHandle);
            return;
          }
        }
        uncertain.current = false;
        setError(ERRORS.inviteInvalid);
        return;
      }

      if (response.status === 429 || code === "rate_limited") {
        setError(ERRORS.rateLimited);
        return;
      }

      if (response.status >= 500) {
        const outcome = await verifyNewLoginKey(candidateHandle);
        if (outcome === "applied") {
          await finishSetup(candidateHandle);
          return;
        }
        await handleUncertainResult(outcome);
        return;
      }

      setError(ERRORS.server);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  if (phase === "missing") {
    return (
      <Shell>
        <section className="card status">
          <h1 className="status-title">Setup link needed</h1>
          <p className="status-body">
            This page needs a one-time invite link. Ask for a fresh invite link and open it in Chrome.
          </p>
        </section>
      </Shell>
    );
  }

  if (phase === "created") {
    return (
      <Shell>
        <section className="card">
          <header className="owner-head">
            <p className="eyebrow">Inbox created</p>
            <h1 className="owner-name">Save your recovery details</h1>
          </header>
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          <RecoveryDetails handle={handle} recoveryCode={credentials.recoveryCode} />
          <p className="hint">Use these details on the Recover page to log in on this device.</p>
          <a className="btn btn-primary" href="/recover">
            Go to Recover
          </a>
        </section>
      </Shell>
    );
  }

  const normalizedHandle = handle.trim().toLowerCase();
  const validHandle = HANDLE_RE.test(normalizedHandle);
  const displayHandle = validHandle ? normalizedHandle : originalHandle;
  const handleChanged = validHandle && normalizedHandle !== originalHandle;

  return (
    <Shell>
      <section className="card">
        <header className="owner-head">
          <p className="eyebrow">Owner setup</p>
          <h1 className="owner-name">
            {phase === "form" ? "Create your inbox" : "Save your recovery details"}
          </h1>
        </header>

        {inApp ? (
          <div className="warning-box" role="alert">
            <p>
              You're in an in-app browser. Storage here may not carry over. Open this setup link in
              Chrome before continuing so your login and keys stay on the device.
            </p>
            {invite.setupLink ? (
              <>
                <button type="button" className="btn btn-secondary btn-small" onClick={copySetupLink}>
                  {copiedLink ? "Setup link copied" : "Copy setup link for Chrome"}
                </button>
                {linkCopyError ? (
                  <p className="hint" role="alert">
                    Copy this link manually: <code className="setup-link">{invite.setupLink}</code>
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}

        {phase === "form" ? (
          <form className="form" onSubmit={generateKeys} noValidate>
            <div className="field">
              <label className="field-label" htmlFor="setup-handle">
                Handle
              </label>
              <input
                id="setup-handle"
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
              <p className="hint">Your public link will be /to/your-handle. 3–20 characters: a-z, 0-9, _.</p>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="setup-name">
                Display name
              </label>
              <input
                id="setup-name"
                className="input"
                type="text"
                value={rawDisplayName}
                onChange={(event) => {
                  setRawDisplayName(event.target.value);
                  if (error) setError("");
                }}
                placeholder="Alice"
                maxLength={60}
                autoComplete="off"
                disabled={busy}
              />
            </div>

            <div className="field">
              <label className="field-label" htmlFor="setup-blurb">
                Blurb <span className="label-optional">(optional)</span>
              </label>
              <textarea
                id="setup-blurb"
                className="textarea textarea-blurb"
                rows={3}
                value={rawBlurb}
                onChange={(event) => {
                  setRawBlurb(event.target.value);
                  if (error) setError("");
                }}
                placeholder="Ask me anything — anonymously."
                maxLength={200}
                disabled={busy}
              />
            </div>

            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : null}

            <button type="submit" className="btn btn-primary" disabled={busy} aria-busy={busy || undefined}>
              {busy ? (
                <>
                  <span className="spinner" aria-hidden="true" />
                  <span>Creating keys…</span>
                </>
              ) : (
                <span>Continue</span>
              )}
            </button>
            <p className="privacy-note">
              Your keys are generated in this browser. Only the invite code, your handle and profile, your
              public key and a hash of your login key are sent to the server.
            </p>
          </form>
        ) : null}

        {phase === "recovery" && credentials && details ? (
          <form className="form" onSubmit={submitSetup} noValidate>
            <RecoveryDetails handle={displayHandle} recoveryCode={credentials.recoveryCode} />

            {editingHandle ? (
              <div className="field">
                <label className="field-label" htmlFor="setup-new-handle">
                  Pick another handle
                </label>
                <input
                  id="setup-new-handle"
                  className="input"
                  type="text"
                  value={handle}
                  onChange={(event) => {
                    setHandle(event.target.value);
                    setSavedConfirmed(false);
                    if (error) setError("");
                  }}
                  placeholder="newhandle"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoComplete="off"
                  disabled={busy}
                />
              </div>
            ) : null}

            {editingHandle && handleChanged ? (
              <p className="warning-box" role="status">
                You changed your handle to @{displayHandle}. Update the handle you saved with your
                recovery code.
              </p>
            ) : null}

            <label className="checkbox-field">
              <input
                type="checkbox"
                checked={savedConfirmed}
                onChange={(event) => {
                  setSavedConfirmed(event.target.checked);
                  if (error && event.target.checked) setError("");
                }}
                disabled={busy}
              />
              <span>I saved my handle and recovery code somewhere safe.</span>
            </label>

            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || !savedConfirmed}
              aria-busy={busy || undefined}
            >
              {busy ? (
                <>
                  <span className="spinner" aria-hidden="true" />
                  <span>Creating your inbox…</span>
                </>
              ) : (
                <span>Create my inbox</span>
              )}
            </button>
            <p className="privacy-note">
              The recovery code stays on this screen and is never sent to the server. After you
              continue, it won't be shown again. The server stores your public key, profile and a hash
              of your login key.
            </p>
          </form>
        ) : null}
      </section>
    </Shell>
  );
}
