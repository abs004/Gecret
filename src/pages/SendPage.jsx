import { useCallback, useEffect, useRef, useState } from "react";
import Shell from "../components/Shell.jsx";
import Turnstile from "../components/Turnstile.jsx";
import { TURNSTILE_SITE_KEY, gchatInviteUrl } from "../config.js";
import { MAX_PLAINTEXT_BYTES, encryptFor } from "../lib/crypto.js";

const MAX_CHARS = 1000;
const HANDLE_RE = /^[a-z0-9_]{3,20}$/;
const UTF8 = new TextEncoder();
const GCHAT_URL = gchatInviteUrl();

const MESSAGES = {
  offline: "You're offline. Reconnect and try again — your message is still here.",
  network: "Couldn't reach the server. Check your connection and try again.",
  rateLimited: "That's a lot of messages for now. Please try again later.",
  turnstile: "Verification didn't go through. Please complete the check and try again.",
  gone: "This link is no longer active, so your message wasn't sent.",
  tooLong: "That message is too long to send. Try shortening it a little.",
  server: "Something went wrong on our side. Please try again in a moment.",
  generic: "Your message wasn't sent. Please try again.",
};

function messageForError(status, code) {
  if (code === "rate_limited" || status === 429) return MESSAGES.rateLimited;
  if (code === "turnstile_failed" || status === 403) return MESSAGES.turnstile;
  if (code === "not_found" || status === 404) return MESSAGES.gone;
  if (status === 413) return MESSAGES.tooLong;
  if (status >= 500) return MESSAGES.server;
  return MESSAGES.generic;
}

function StatusCard({ title, body, action }) {
  return (
    <Shell>
      <section className="card status">
        <h1 className="status-title">{title}</h1>
        <p className="status-body">{body}</p>
        {action}
      </section>
    </Shell>
  );
}

export default function SendPage({ handle }) {
  const validHandle = HANDLE_RE.test(handle);
  const [owner, setOwner] = useState(null);
  const [loadState, setLoadState] = useState(validHandle ? "loading" : "missing");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!validHandle) {
      setLoadState("missing");
      return undefined;
    }
    let cancelled = false;
    const controller = new AbortController();
    setLoadState("loading");
    fetch(`/api/owner/${encodeURIComponent(handle)}`, {
      signal: controller.signal,
      credentials: "omit",
      headers: { Accept: "application/json" },
    })
      .then(async (response) => {
        if (response.status === 404) {
          if (!cancelled) setLoadState("missing");
          return;
        }
        if (!response.ok) throw new Error("request failed");
        const data = await response.json();
        if (cancelled) return;
        if (data && typeof data.display_name === "string" && typeof data.public_key === "string") {
          setOwner({
            display_name: data.display_name,
            blurb: typeof data.blurb === "string" ? data.blurb : "",
            public_key: data.public_key,
          });
          setLoadState("ready");
        } else {
          setLoadState("error");
        }
      })
      .catch((error) => {
        if (!cancelled && error.name !== "AbortError") setLoadState("error");
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [handle, validHandle, reloadKey]);

  useEffect(() => {
    if (owner) document.title = `${owner.display_name} · Gecret`;
  }, [owner]);

  if (loadState === "loading") {
    return (
      <Shell>
        <section className="card status" aria-busy="true">
          <span className="spinner" aria-hidden="true" />
          <p className="status-body">Loading…</p>
        </section>
      </Shell>
    );
  }

  if (loadState === "missing") {
    return (
      <StatusCard
        title="This link isn't active."
        body="Ask for a fresh link, or check that it was typed correctly."
      />
    );
  }

  if (loadState === "error") {
    return (
      <StatusCard
        title="Couldn't load this page."
        body="Check your connection and try again."
        action={
          <button type="button" className="btn btn-primary" onClick={() => setReloadKey((k) => k + 1)}>
            Try again
          </button>
        }
      />
    );
  }

  if (!TURNSTILE_SITE_KEY) {
    return (
      <StatusCard
        title="This page isn't ready yet."
        body="Verification is not configured. Please try again later."
      />
    );
  }

  if (!owner) return null;
  return <SendForm owner={owner} handle={handle} />;
}

function SendForm({ owner, handle }) {
  const [text, setText] = useState("");
  const [token, setToken] = useState(null);
  const [widgetError, setWidgetError] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [error, setError] = useState(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  // Synchronous lock: stops a second submit before React re-renders the disabled button.
  const inFlight = useRef(false);

  const byteLength = UTF8.encode(text).length;
  const tooLong = byteLength > MAX_PLAINTEXT_BYTES;
  const canSend = !sending && !tooLong && text.trim().length > 0 && Boolean(token);

  const resetWidget = useCallback(() => {
    setToken(null);
    setWidgetError(false);
    setResetKey((key) => key + 1);
  }, []);

  const handleToken = useCallback((nextToken) => {
    setToken(nextToken);
    if (nextToken) {
      setWidgetError(false);
      setError((previous) => (previous === MESSAGES.turnstile ? null : previous));
    }
  }, []);

  const handleWidgetError = useCallback(() => {
    setToken(null);
    setWidgetError(true);
  }, []);

  async function onSubmit(event) {
    event.preventDefault();
    if (inFlight.current || !canSend) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    let ok = false;

    try {
      if (navigator.onLine === false) {
        setError(MESSAGES.offline);
        return;
      }

      // Encryption happens here, in the sender's browser. Only ciphertext leaves the device.
      let payload;
      try {
        payload = await encryptFor(owner.public_key, text);
      } catch (encryptError) {
        setError(encryptError && encryptError.code === "MESSAGE_TOO_LONG" ? MESSAGES.tooLong : MESSAGES.generic);
        return;
      }

      let response;
      try {
        response = await fetch("/api/submit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "omit", // no cookies are sent with a submission
          cache: "no-store",
          body: JSON.stringify({ handle, ...payload, turnstileToken: token }),
        });
      } catch {
        setError(navigator.onLine === false ? MESSAGES.offline : MESSAGES.network);
        return;
      }

      if (response.ok) {
        ok = true;
        setSent(true);
        return;
      }

      let code = "";
      try {
        code = (await response.json()).error || "";
      } catch {
        // Non-JSON error (e.g. edge rate limit); fall back to the status code.
      }
      setError(messageForError(response.status, code));
    } catch {
      setError(MESSAGES.generic);
    } finally {
      inFlight.current = false;
      setSending(false);
      // Turnstile tokens are single-use: after any failure, fetch a fresh one before retrying.
      if (!ok) resetWidget();
    }
  }

  if (sent) {
    return (
      <Shell>
        <section className="card sent">
          <div className="sent-badge" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
          </div>
          <h1 className="sent-title">Sent</h1>
          <p className="sent-text">Your anonymous message is in {owner.display_name}'s inbox.</p>
          <p className="sent-sub">They can't see who sent it.</p>
          <div className="sent-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setText("");
                setError(null);
                setSent(false);
                resetWidget();
              }}
            >
              Send another
            </button>
          </div>
          {GCHAT_URL ? (
            <a className="gchat-link" href={GCHAT_URL} target="_blank" rel="noopener noreferrer">
              Curious about G-Chat? Chat with someone from campus →
            </a>
          ) : null}
        </section>
      </Shell>
    );
  }

  return (
    <Shell>
      <section className="card">
        <header className="owner-head">
          <p className="eyebrow">Send an anonymous message to</p>
          <h1 className="owner-name">{owner.display_name}</h1>
          {owner.blurb ? <p className="owner-blurb">{owner.blurb}</p> : null}
        </header>

        <form className="form" onSubmit={onSubmit} noValidate>
          <div className="field">
            <label className="sr-only" htmlFor="message">
              Your message
            </label>
            <textarea
              id="message"
              className={tooLong ? "textarea over" : "textarea"}
              rows={5}
              maxLength={MAX_CHARS}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                if (error) setError(null);
              }}
              placeholder="Write your message…"
              disabled={sending}
              autoComplete="off"
              aria-describedby="message-meta"
              aria-invalid={tooLong || undefined}
            />
            <div className="field-meta" id="message-meta">
              <span>Be Respectful.</span>
              <span className={tooLong ? "counter over" : "counter"}>
                {text.length}/{MAX_CHARS}
              </span>
            </div>
            {tooLong ? (
              <p className="hint over" role="alert">
                Too long to send — emojis and Malayalam use more space per character. Please shorten it.
              </p>
            ) : null}
          </div>

          <Turnstile
            siteKey={TURNSTILE_SITE_KEY}
            resetKey={resetKey}
            onToken={handleToken}
            onError={handleWidgetError}
          />

          {widgetError ? (
            <p className="form-error" role="alert">
              Verification couldn't load. Check your connection.{" "}
              <button type="button" className="link-btn" onClick={resetWidget}>
                Retry
              </button>
            </p>
          ) : null}

          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}

          <button type="submit" className="btn btn-primary" disabled={!canSend} aria-busy={sending || undefined}>
            {sending ? (
              <>
                <span className="spinner" aria-hidden="true" />
                <span>Sending…</span>
              </>
            ) : (
              <span>Send</span>
            )}
          </button>

          <p className="privacy-note">
            We don't store who sent this. Messages are encrypted so only {owner.display_name} can read
            them. The server stores the encrypted message, the recipient inbox, the UTC day and the
            sending time (shown only in their inbox). If they enabled notifications, the alert says
            only "New anonymous message" — no message text, sender details or time. Deleted messages
            may remain in database backups, and whoever runs this site controls the code your browser
            runs.
          </p>
        </form>
      </section>
    </Shell>
  );
}
