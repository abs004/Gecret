import { useEffect, useMemo, useRef, useState } from "react";
import { isInAppBrowser } from "../lib/browser.js";
import { createStoryCardBlob } from "../lib/storyCanvas.js";
import { STORY_REPLY_MAX_CHARS } from "../lib/storyLayout.js";

function canSharePng(blob, filename) {
  if (typeof navigator === "undefined" || typeof File === "undefined") return false;
  if (typeof navigator.share !== "function" || typeof navigator.canShare !== "function") return false;
  try {
    const file = new File([blob], filename, { type: "image/png" });
    return Boolean(navigator.canShare({ files: [file] }));
  } catch {
    return false;
  }
}

function makeFilename(handle) {
  const safeHandle = String(handle || "owner").replace(/[^a-z0-9_-]/gi, "");
  return `gecret-story-${safeHandle || "owner"}.png`;
}

export default function StoryCardExport({ message, handle, onClose }) {
  const [reply, setReply] = useState("");
  const [blob, setBlob] = useState(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [previewLoading, setPreviewLoading] = useState(true);
  const [previewError, setPreviewError] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionBusy, setActionBusy] = useState(null); // null | "share"
  const previewUrlRef = useRef("");
  const closeButtonRef = useRef(null);
  const inApp = useMemo(
    () => isInAppBrowser(typeof navigator === "undefined" ? "" : navigator.userAgent),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError("");

    const timer = window.setTimeout(async () => {
      try {
        const nextBlob = await createStoryCardBlob({
          message,
          reply,
          handle,
          origin: window.location.origin,
        });
        if (cancelled) return;
        const nextUrl = URL.createObjectURL(nextBlob);
        if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = nextUrl;
        setPreviewUrl(nextUrl);
        setBlob(nextBlob);
        setPreviewLoading(false);
      } catch {
        if (!cancelled) {
          if (previewUrlRef.current) {
            URL.revokeObjectURL(previewUrlRef.current);
            previewUrlRef.current = "";
          }
          setPreviewUrl("");
          setBlob(null);
          setPreviewLoading(false);
          setPreviewError("Couldn't create the story image in this browser.");
        }
      }
    }, reply ? 140 : 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [message, reply, handle]);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = "";
      }
    };
  }, []);

  useEffect(() => {
    if (closeButtonRef.current) closeButtonRef.current.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(event) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const filename = makeFilename(handle);
  const previewReady = Boolean(blob && previewUrl && !previewLoading && !previewError);
  const shareSupported = Boolean(blob && canSharePng(blob, filename));
  const showLongPressHint = inApp && (!shareSupported || Boolean(actionError));

  async function shareStory() {
    if (!blob || actionBusy) return;
    setActionError("");
    setActionBusy("share");
    try {
      const file = new File([blob], filename, { type: "image/png" });
      await navigator.share({ files: [file], title: "Gecret story" });
    } catch (error) {
      if (!error || error.name !== "AbortError") {
        setActionError("Couldn't open the share sheet. You can download the image instead.");
      }
    } finally {
      setActionBusy(null);
    }
  }

  function downloadStory() {
    if (!blob || !previewUrl || actionBusy) return;
    setActionError("");
    try {
      const anchor = document.createElement("a");
      anchor.href = previewUrl;
      anchor.download = filename;
      anchor.rel = "noopener";
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch {
      setActionError("Couldn't start the download. Long-press the preview image to save it.");
    }
  }

  return (
    <div
      className="story-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !actionBusy) onClose();
      }}
    >
      <section
        className="story-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="story-export-title"
      >
        <header className="story-modal-head">
          <div>
            <p className="eyebrow">Story card</p>
            <h2 className="story-modal-title" id="story-export-title">
              Share as story
            </h2>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="story-close"
            onClick={onClose}
            aria-label="Close story preview"
          >
            &times;
          </button>
        </header>

        <div className="story-body">
          <div className="story-preview-frame">
            {previewUrl ? (
              <img
                className="story-preview-image"
                src={previewUrl}
                alt="Story card preview"
                draggable={false}
              />
            ) : previewError ? (
              <div className="story-preview-placeholder story-preview-error">
                <span>Preview unavailable</span>
              </div>
            ) : (
              <div className="story-preview-placeholder" aria-busy="true">
                <span className="spinner" aria-hidden="true" />
                <span>Creating preview…</span>
              </div>
            )}
            {previewLoading && previewUrl ? (
              <div className="story-preview-updating" role="status">
                <span className="spinner" aria-hidden="true" />
                <span>Updating preview…</span>
              </div>
            ) : null}
          </div>

          <div className="story-controls">
            <div className="field">
              <label className="field-label" htmlFor="story-reply">
                Optional reply
              </label>
              <textarea
                id="story-reply"
                className="textarea story-reply"
                rows={2}
                maxLength={STORY_REPLY_MAX_CHARS}
                value={reply}
                onChange={(event) => {
                  setReply(event.target.value);
                  if (actionError) setActionError("");
                }}
                placeholder="Add your answer under the message…"
                disabled={actionBusy === "share"}
                aria-describedby="story-reply-hint"
              />
              <div className="field-meta">
                <span className="hint" id="story-reply-hint">
                  Shown under the message. Not saved.
                </span>
                <span className="counter">
                  {reply.length}/{STORY_REPLY_MAX_CHARS}
                </span>
              </div>
            </div>

            {previewError ? (
              <p className="form-error" role="alert">
                {previewError}
              </p>
            ) : null}
            {actionError ? (
              <p className="form-error" role="alert">
                {actionError}
              </p>
            ) : null}

            {previewReady && shareSupported ? (
              <div className="story-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={shareStory}
                  disabled={!previewReady || actionBusy !== null}
                  aria-busy={actionBusy === "share" || undefined}
                >
                  {actionBusy === "share" ? (
                    <>
                      <span className="spinner" aria-hidden="true" />
                      <span>Opening share sheet…</span>
                    </>
                  ) : (
                    <span>Share to story</span>
                  )}
                </button>
                {!inApp ? (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={downloadStory}
                    disabled={!previewReady || actionBusy !== null}
                  >
                    Download PNG instead
                  </button>
                ) : null}
              </div>
            ) : null}

            {previewReady && !shareSupported && !inApp ? (
              <div className="story-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={downloadStory}
                  disabled={!previewReady || actionBusy !== null}
                >
                  Download PNG
                </button>
              </div>
            ) : null}

            {showLongPressHint && previewUrl ? (
              <p className="story-save-hint" role="note">
                <strong>Long-press the image</strong> to save it to your photos, then share it to your
                story.
              </p>
            ) : null}

            <p className="hint story-privacy">
              Created on this device. Your message and reply are never uploaded.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
