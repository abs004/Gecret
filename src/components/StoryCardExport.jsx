import { useEffect, useMemo, useRef, useState } from "react";
import { isInAppBrowser } from "../lib/browser.js";
import { createStoryBlobs } from "../lib/storyCanvas.js";
import { makeStoryFilename, runSequentialDownloads, waitForDownloadDelay } from "../lib/storyDownload.js";
import { isLongStoryMessage } from "../lib/storyLayout.js";
import {
  STORY_THEMES,
  getStoryThemeStorage,
  readStoredStoryTheme,
  writeStoredStoryTheme,
} from "../lib/storyThemes.js";

function canShareFiles(files) {
  if (typeof navigator === "undefined" || typeof File === "undefined") return false;
  if (typeof navigator.share !== "function" || typeof navigator.canShare !== "function") return false;
  if (!Array.isArray(files) || files.length === 0) return false;
  try {
    return Boolean(navigator.canShare({ files }));
  } catch {
    return false;
  }
}

export default function StoryCardExport({ message, handle, onClose }) {
  const [blobs, setBlobs] = useState([]);
  const [previewUrls, setPreviewUrls] = useState([]);
  const [previewSplit, setPreviewSplit] = useState(null);
  const [previewTheme, setPreviewTheme] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(true);
  const [previewError, setPreviewError] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionBusy, setActionBusy] = useState(null); // null | "share" | "share-all" | "share-N" | "download-all"
  const [downloadProgress, setDownloadProgress] = useState(null); // { current, total } | null
  const [splitEnabled, setSplitEnabled] = useState(false);
  const [themeId, setThemeId] = useState(() => readStoredStoryTheme(getStoryThemeStorage()));
  const previewUrlsRef = useRef([]);
  const activeAnchorsRef = useRef(new Set());
  const anchorTimersRef = useRef(new Set());
  const downloadAbortRef = useRef(null);
  const downloadInFlightRef = useRef(false);
  const closeButtonRef = useRef(null);
  const inApp = useMemo(
    () => isInAppBrowser(typeof navigator === "undefined" ? "" : navigator.userAgent),
    [],
  );
  const canSplit = useMemo(() => isLongStoryMessage(message), [message]);
  const splitActive = canSplit && splitEnabled;

  useEffect(() => {
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError("");
    setActionError("");

    (async () => {
      try {
        const nextBlobs = await createStoryBlobs({ message, split: splitActive, themeId });
        if (cancelled) return;
        const nextUrls = nextBlobs.map((blob) => URL.createObjectURL(blob));
        for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
        previewUrlsRef.current = nextUrls;
        setPreviewUrls(nextUrls);
        setBlobs(nextBlobs);
        setPreviewSplit(splitActive);
        setPreviewTheme(themeId);
        setPreviewLoading(false);
      } catch {
        if (cancelled) return;
        for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
        previewUrlsRef.current = [];
        setPreviewUrls([]);
        setBlobs([]);
        setPreviewSplit(null);
        setPreviewTheme(null);
        setPreviewLoading(false);
        setPreviewError("Couldn't create the story image in this browser.");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [message, splitActive, themeId]);

  useEffect(() => {
    return () => {
      downloadAbortRef.current?.abort();
      downloadAbortRef.current = null;
      for (const timer of anchorTimersRef.current) clearTimeout(timer);
      anchorTimersRef.current.clear();
      for (const anchor of activeAnchorsRef.current) anchor.remove();
      activeAnchorsRef.current.clear();
      for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
      previewUrlsRef.current = [];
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

  const pageCount = blobs.length;
  const previewModeMatches = previewSplit === splitActive;
  const previewReady = Boolean(
    blobs.length > 0 &&
      previewUrls.length === blobs.length &&
      !previewLoading &&
      !previewError &&
      previewModeMatches &&
      previewTheme === themeId,
  );
  // Keep action buttons visible (but disabled) while only the colour regenerates.
  const showActions = !previewError && blobs.length > 0 && previewModeMatches;
  const files = useMemo(() => {
    if (blobs.length === 0) return [];
    return blobs.map(
      (blob, index) =>
        new File([blob], makeStoryFilename(handle, index, blobs.length), { type: "image/png" }),
    );
  }, [blobs, handle]);
  const shareAllCapable = pageCount > 1 && canShareFiles(files);
  const shareSingleCapable = files.length > 0 && canShareFiles(files.slice(0, 1));
  const shareAllSupported = previewReady && shareAllCapable;
  const shareSingleSupported = previewReady && shareSingleCapable;
  const shareAnySupported = shareAllSupported || shareSingleSupported;
  const showLongPressHint = inApp && previewReady && (!shareAnySupported || Boolean(actionError));

  function selectTheme(nextThemeId) {
    if (actionBusy !== null || nextThemeId === themeId) return;
    setThemeId(nextThemeId);
    writeStoredStoryTheme(nextThemeId, getStoryThemeStorage());
  }

  async function shareFiles(targetFiles, busyKey) {
    if (!previewReady || !targetFiles.length || actionBusy !== null) return;
    setActionError("");
    setActionBusy(busyKey);
    try {
      await navigator.share({ files: targetFiles, title: "Gecret story" });
    } catch (error) {
      if (!error || error.name !== "AbortError") {
        setActionError(
          targetFiles.length > 1
            ? "Couldn't open the share sheet. You can download the images instead."
            : "Couldn't open the share sheet. You can download the image instead.",
        );
      }
    } finally {
      setActionBusy(null);
    }
  }

  function triggerDownload(url, filename) {
    if (!url || !filename) throw new Error("Missing download part");
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    activeAnchorsRef.current.add(anchor);
    try {
      anchor.click();
    } catch (error) {
      activeAnchorsRef.current.delete(anchor);
      anchor.remove();
      throw error;
    }
    // Keep the anchor and object URL alive so the browser can start the download.
    const timer = setTimeout(() => {
      anchorTimersRef.current.delete(timer);
      activeAnchorsRef.current.delete(anchor);
      anchor.remove();
    }, 1500);
    anchorTimersRef.current.add(timer);
  }

  function downloadPart(index) {
    if (!previewReady || actionBusy || !previewUrls[index] || !files[index]) return;
    setActionError("");
    try {
      triggerDownload(previewUrls[index], files[index].name);
    } catch {
      setActionError("Couldn't start the download. Long-press the preview image to save it.");
    }
  }

  async function downloadAll() {
    if (!previewReady || actionBusy !== null || downloadInFlightRef.current) return;
    if (files.length === 0 || previewUrls.length !== files.length) return;

    downloadInFlightRef.current = true;
    const controller = new AbortController();
    downloadAbortRef.current = controller;
    setActionError("");
    setActionBusy("download-all");
    setDownloadProgress({ current: 1, total: files.length });
    const parts = files.map((file, index) => ({
      url: previewUrls[index],
      name: file.name,
    }));

    try {
      await runSequentialDownloads({
        parts,
        onProgress: ({ current, total }) => {
          if (!controller.signal.aborted) setDownloadProgress({ current, total });
        },
        isCancelled: () => controller.signal.aborted,
        wait: (ms) => waitForDownloadDelay(ms, controller.signal),
        trigger: (part) => triggerDownload(part.url, part.name),
      });
    } catch {
      if (!controller.signal.aborted) {
        setActionError("Couldn't start the downloads. Use the download button on each part.");
      }
    } finally {
      if (downloadAbortRef.current === controller) downloadAbortRef.current = null;
      downloadInFlightRef.current = false;
      if (!controller.signal.aborted) {
        setActionBusy(null);
        setDownloadProgress(null);
      }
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
        className={`story-modal${pageCount > 1 ? " story-modal-split" : ""}`}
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
          <div className="story-preview-column">
            {previewUrls.length === 0 ? (
              <div className="story-preview-frame">
                {previewError ? (
                  <div className="story-preview-placeholder story-preview-error">
                    <span>Preview unavailable</span>
                  </div>
                ) : (
                  <div className="story-preview-placeholder" aria-busy="true">
                    <span className="spinner" aria-hidden="true" />
                    <span>Creating preview…</span>
                  </div>
                )}
              </div>
            ) : pageCount > 1 ? (
              <div className="story-preview-list">
                {previewUrls.map((url, index) => (
                  <figure className="story-preview-part" key={url}>
                    <div className="story-preview-frame">
                      <img
                        className="story-preview-image"
                        src={url}
                        alt={`Story card part ${index + 1} of ${previewUrls.length}`}
                        draggable={false}
                      />
                    </div>
                    <figcaption className="story-preview-part-label">
                      Part {index + 1} of {previewUrls.length}
                    </figcaption>
                    {!inApp || (shareSingleCapable && !shareAllCapable) ? (
                      <div className="story-part-actions">
                        {!inApp ? (
                          <button
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => downloadPart(index)}
                            disabled={!previewReady || actionBusy !== null}
                            aria-label={`Download part ${index + 1} of ${previewUrls.length}`}
                          >
                            Download PNG
                          </button>
                        ) : null}
                        {shareSingleCapable && !shareAllCapable ? (
                          <button
                            type="button"
                            className="btn btn-secondary"
                            onClick={() => shareFiles([files[index]], `share-${index}`)}
                            disabled={!previewReady || actionBusy !== null}
                            aria-busy={actionBusy === `share-${index}` || undefined}
                            aria-label={`Share part ${index + 1} of ${previewUrls.length}`}
                          >
                            {actionBusy === `share-${index}` ? "Sharing…" : "Share"}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </figure>
                ))}
              </div>
            ) : (
              <div className="story-preview-frame">
                <img
                  className="story-preview-image"
                  src={previewUrls[0]}
                  alt="Story card preview"
                  draggable={false}
                />
              </div>
            )}

            {previewLoading && previewUrls.length > 0 ? (
              <div className="story-preview-updating" role="status">
                <span className="spinner" aria-hidden="true" />
                <span>Updating preview…</span>
              </div>
            ) : null}
            {previewUrls.length > 0 ? (
              <p className="hint story-preview-meta">
                {pageCount > 1
                  ? `${pageCount} transparent PNGs`
                  : "PNG with transparent background"}
              </p>
            ) : null}
          </div>

          <div className="story-controls">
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

            <fieldset className="story-theme-fieldset">
              <legend className="story-theme-legend">Card colour</legend>
              <div className="story-theme-swatches">
                {STORY_THEMES.map((option) => (
                  <label
                    className={`story-swatch${themeId === option.id ? " is-selected" : ""}`}
                    key={option.id}
                  >
                    <input
                      type="radio"
                      className="story-swatch-input"
                      name="story-theme"
                      value={option.id}
                      checked={themeId === option.id}
                      onChange={() => selectTheme(option.id)}
                      disabled={actionBusy !== null}
                    />
                    <span
                      className={`story-swatch-chip story-swatch-${option.id}`}
                      aria-hidden="true"
                    />
                    <span className="story-swatch-label">{option.label}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            {canSplit ? (
              <label className="checkbox-field story-split-toggle">
                <input
                  type="checkbox"
                  checked={splitEnabled}
                  onChange={(event) => setSplitEnabled(event.target.checked)}
                  disabled={actionBusy !== null}
                />
                <span>Split into multiple images</span>
              </label>
            ) : null}

            {showActions && pageCount === 1 && shareSingleCapable ? (
              <div className="story-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => shareFiles(files, "share")}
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
                    onClick={() => downloadPart(0)}
                    disabled={!previewReady || actionBusy !== null}
                  >
                    Download PNG instead
                  </button>
                ) : null}
              </div>
            ) : null}

            {showActions && pageCount === 1 && !shareSingleCapable && !inApp ? (
              <div className="story-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => downloadPart(0)}
                  disabled={!previewReady || actionBusy !== null}
                >
                  Download PNG
                </button>
              </div>
            ) : null}

            {showActions && pageCount > 1 ? (
              <>
                <div className="story-actions">
                  {shareAllCapable ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => shareFiles(files, "share-all")}
                      disabled={!previewReady || actionBusy !== null}
                      aria-busy={actionBusy === "share-all" || undefined}
                    >
                      {actionBusy === "share-all" ? (
                        <>
                          <span className="spinner" aria-hidden="true" />
                          <span>Opening share sheet…</span>
                        </>
                      ) : (
                        <span>Share all {pageCount} to story</span>
                      )}
                    </button>
                  ) : null}
                  {!inApp ? (
                    <button
                      type="button"
                      className={shareAllSupported ? "btn btn-secondary" : "btn btn-primary"}
                      onClick={downloadAll}
                      disabled={!previewReady || actionBusy !== null}
                      aria-busy={actionBusy === "download-all" || undefined}
                    >
                      {actionBusy === "download-all" ? (
                        <>
                          <span className="spinner" aria-hidden="true" />
                          <span aria-live="polite">
                            {downloadProgress
                              ? `Downloading ${downloadProgress.current} of ${downloadProgress.total}`
                              : "Starting downloads…"}
                          </span>
                        </>
                      ) : (
                        <span>Download all {pageCount} PNGs</span>
                      )}
                    </button>
                  ) : null}
                </div>
                {!shareAllCapable && shareSingleCapable ? (
                  <p className="hint">Share each part one at a time from its preview.</p>
                ) : null}
              </>
            ) : null}

            {showLongPressHint && previewUrls.length > 0 ? (
              <p className="story-save-hint" role="note">
                <strong>Long-press the image</strong> to save it to your photos, then share it to your
                story.
              </p>
            ) : null}

            <p className="hint story-privacy">
              Created on this device. Your message is never uploaded.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
