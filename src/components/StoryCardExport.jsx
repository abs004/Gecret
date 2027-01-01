import { useEffect, useMemo, useRef, useState } from "react";
import { isInAppBrowser } from "../lib/browser.js";
import {
  createStoryBlobs,
  createStoryPhotoBlobs,
  createStoryPhotoLayers,
  drawPhotoComposition,
} from "../lib/storyCanvas.js";
import { makeStoryFilename, runSequentialDownloads, waitForDownloadDelay } from "../lib/storyDownload.js";
import { isLongStoryMessage } from "../lib/storyLayout.js";
import {
  STORY_PHOTO_BOX_SCALE,
  STORY_PHOTO_DIM,
  STORY_PHOTO_HEIGHT,
  STORY_PHOTO_WIDTH,
  STORY_PHOTO_ZOOM,
  clampBoxScale,
  clampPhotoDim,
  clampPhotoZoom,
  formatPhotoLoadError,
  getCoverPlacement,
  loadStoryPhoto,
} from "../lib/storyPhoto.js";
import {
  STORY_THEMES,
  getStoryThemeStorage,
  readStoredStoryTheme,
  writeStoredStoryTheme,
} from "../lib/storyThemes.js";

const PHOTO_PREVIEW_WIDTH = 540;
const PHOTO_PREVIEW_HEIGHT = 960;
const PHOTO_PREVIEW_SCALE = PHOTO_PREVIEW_WIDTH / STORY_PHOTO_WIDTH;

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

function StoryPhotoStage({
  layer,
  photo,
  zoom,
  offsetX,
  offsetY,
  boxScale,
  dim,
  ariaLabel,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
}) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !layer || !photo) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    drawPhotoComposition(ctx, {
      layer,
      photo,
      transform: { zoom, offsetX, offsetY },
      boxScale,
      dim,
      scale: PHOTO_PREVIEW_SCALE,
    });
  }, [layer, photo, zoom, offsetX, offsetY, boxScale, dim]);

  return (
    <canvas
      ref={canvasRef}
      className="story-photo-stage"
      width={PHOTO_PREVIEW_WIDTH}
      height={PHOTO_PREVIEW_HEIGHT}
      role="img"
      aria-label={ariaLabel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    />
  );
}

export default function StoryCardExport({ message, handle, onClose }) {
  const [blobs, setBlobs] = useState([]);
  const [previewUrls, setPreviewUrls] = useState([]);
  const [previewSplit, setPreviewSplit] = useState(null);
  const [previewTheme, setPreviewTheme] = useState(null);
  const [previewHasPhoto, setPreviewHasPhoto] = useState(null);
  const [previewKey, setPreviewKey] = useState("");
  const [previewLoading, setPreviewLoading] = useState(true);
  const [previewError, setPreviewError] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionBusy, setActionBusy] = useState(null); // null | "share" | "share-all" | "share-N" | "download-all"
  const [downloadProgress, setDownloadProgress] = useState(null); // { current, total } | null
  const [splitEnabled, setSplitEnabled] = useState(false);
  const [themeId, setThemeId] = useState(() => readStoredStoryTheme(getStoryThemeStorage()));
  const [photo, setPhoto] = useState(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const [photoZoom, setPhotoZoom] = useState(STORY_PHOTO_ZOOM.default);
  const [photoOffset, setPhotoOffset] = useState({ x: 0, y: 0 });
  const [photoBoxScale, setPhotoBoxScale] = useState(STORY_PHOTO_BOX_SCALE.default);
  const [photoDim, setPhotoDim] = useState(STORY_PHOTO_DIM.default);
  const [photoLayers, setPhotoLayers] = useState({ key: "", layers: [] });
  const previewUrlsRef = useRef([]);
  const activeAnchorsRef = useRef(new Set());
  const anchorTimersRef = useRef(new Set());
  const downloadAbortRef = useRef(null);
  const downloadInFlightRef = useRef(false);
  const closeButtonRef = useRef(null);
  const photoInputRef = useRef(null);
  const photoDragRef = useRef(null);
  const photoRef = useRef(null);
  const photoIdRef = useRef(0);
  const mountedRef = useRef(true);
  const inApp = useMemo(
    () => isInAppBrowser(typeof navigator === "undefined" ? "" : navigator.userAgent),
    [],
  );
  const canSplit = useMemo(() => isLongStoryMessage(message), [message]);
  const splitActive = canSplit && splitEnabled;
  const hasPhoto = Boolean(photo);
  const photoId = photo ? photo.id : 0;
  const layerKey = `${splitActive ? "split" : "single"}:${themeId}`;
  const renderKey = hasPhoto
    ? `${layerKey}:photo:${photoId}:${photoZoom.toFixed(2)}:${photoOffset.x.toFixed(2)}:${photoOffset.y.toFixed(2)}:${photoBoxScale.toFixed(2)}:${photoDim.toFixed(2)}`
    : `${layerKey}:transparent`;
  const photoLayersAvailable = hasPhoto && photoLayers.layers.length > 0;
  const photoLayersReady = photoLayersAvailable && photoLayers.key === layerKey;

  useEffect(() => {
    if (!hasPhoto) {
      setPhotoLayers((previous) =>
        previous.key === "" && previous.layers.length === 0 ? previous : { key: "", layers: [] },
      );
      return;
    }
    let cancelled = false;
    createStoryPhotoLayers({ message, split: splitActive, themeId })
      .then((layers) => {
        if (!cancelled) setPhotoLayers({ key: layerKey, layers });
      })
      .catch(() => {
        if (!cancelled) {
          setPhotoLayers({ key: "", layers: [] });
          setPreviewLoading(false);
          setPreviewError("Couldn't create the story image in this browser.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [message, splitActive, themeId, layerKey, hasPhoto, photoId]);

  useEffect(() => {
    let cancelled = false;
    let timer = null;
    if (hasPhoto && !photoLayersReady) {
      setPreviewLoading(true);
      return () => {
        cancelled = true;
      };
    }
    setPreviewLoading(true);
    setPreviewError("");
    setActionError("");

    const run = async () => {
      try {
        const nextBlobs = hasPhoto
          ? await createStoryPhotoBlobs({
              layers: photoLayers.layers,
              photo,
              transform: { zoom: photoZoom, offsetX: photoOffset.x, offsetY: photoOffset.y },
              boxScale: photoBoxScale,
              dim: photoDim,
              shouldCancel: () => cancelled,
            })
          : await createStoryBlobs({ message, split: splitActive, themeId });
        if (cancelled) return;
        const nextUrls = nextBlobs.map((blob) => URL.createObjectURL(blob));
        for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
        previewUrlsRef.current = nextUrls;
        setPreviewUrls(nextUrls);
        setBlobs(nextBlobs);
        setPreviewSplit(splitActive);
        setPreviewTheme(themeId);
        setPreviewHasPhoto(hasPhoto);
        setPreviewKey(renderKey);
        setPreviewLoading(false);
      } catch {
        if (cancelled) return;
        for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
        previewUrlsRef.current = [];
        setPreviewUrls([]);
        setBlobs([]);
        setPreviewSplit(null);
        setPreviewTheme(null);
        setPreviewHasPhoto(null);
        setPreviewKey("");
        setPreviewLoading(false);
        setPreviewError("Couldn't create the story image in this browser.");
      }
    };

    // Debounce while dragging the photo: the live canvas stays responsive, while
    // exported PNGs and action buttons update only after movement settles.
    timer = setTimeout(run, hasPhoto ? 70 : 0);
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [
    message,
    splitActive,
    themeId,
    hasPhoto,
    photo,
    photoZoom,
    photoOffset.x,
    photoOffset.y,
    photoBoxScale,
    photoDim,
    photoLayers,
    photoLayersReady,
    renderKey,
  ]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      downloadAbortRef.current?.abort();
      downloadAbortRef.current = null;
      for (const timer of anchorTimersRef.current) clearTimeout(timer);
      anchorTimersRef.current.clear();
      for (const anchor of activeAnchorsRef.current) anchor.remove();
      activeAnchorsRef.current.clear();
      for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
      previewUrlsRef.current = [];
      const currentPhoto = photoRef.current;
      photoRef.current = null;
      currentPhoto?.dispose?.();
    };
  }, []);

  useEffect(() => {
    if (closeButtonRef.current) closeButtonRef.current.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(event) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  const pageCount = photoLayersAvailable ? photoLayers.layers.length : blobs.length;
  const previewModeMatches = previewSplit === splitActive && previewHasPhoto === hasPhoto;
  const previewReady = Boolean(
    blobs.length > 0 &&
      previewUrls.length === blobs.length &&
      !previewLoading &&
      !photoBusy &&
      !previewError &&
      previewModeMatches &&
      previewTheme === themeId &&
      previewKey === renderKey &&
      (!hasPhoto || (photoLayersReady && blobs.length === photoLayers.layers.length)),
  );
  // Keep action buttons visible (but disabled) while the image regenerates
  // (colour, photo, drag/zoom, dim or box size); only split-count changes hide them.
  const showActions = !previewError && blobs.length > 0 && previewSplit === splitActive;
  const photoControlsDisabled = actionBusy !== null || photoBusy;
  const transparentPreviewVisible =
    !hasPhoto && previewModeMatches && previewUrls.length > 0;
  const hasVisiblePreview = hasPhoto ? photoLayersAvailable : transparentPreviewVisible;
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

  function openPhotoPicker() {
    if (photoControlsDisabled) return;
    setPhotoError("");
    photoInputRef.current?.click();
  }

  async function handlePhotoFile(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (!file || actionBusy !== null) return;
    setPhotoError("");
    setPhotoBusy(true);
    try {
      const loaded = await loadStoryPhoto(file);
      if (!mountedRef.current) {
        loaded.dispose?.();
        return;
      }
      const next = { ...loaded, id: ++photoIdRef.current };
      const previous = photoRef.current;
      photoRef.current = next;
      setPhoto(next);
      setPhotoZoom(STORY_PHOTO_ZOOM.default);
      setPhotoOffset({ x: 0, y: 0 });
      setPhotoBoxScale(STORY_PHOTO_BOX_SCALE.default);
      setPhotoDim(STORY_PHOTO_DIM.default);
      previous?.dispose?.();
    } catch (error) {
      if (mountedRef.current) setPhotoError(formatPhotoLoadError(error, file));
    } finally {
      if (mountedRef.current) setPhotoBusy(false);
    }
  }

  function removePhoto() {
    if (photoControlsDisabled) return;
    photoDragRef.current = null;
    const previous = photoRef.current;
    photoRef.current = null;
    setPhoto(null);
    setPhotoError("");
    setPhotoZoom(STORY_PHOTO_ZOOM.default);
    setPhotoOffset({ x: 0, y: 0 });
    setPhotoBoxScale(STORY_PHOTO_BOX_SCALE.default);
    setPhotoDim(STORY_PHOTO_DIM.default);
    previous?.dispose?.();
  }

  function changePhotoZoom(value) {
    const zoom = clampPhotoZoom(value);
    if (photo) {
      const placement = getCoverPlacement({
        photoWidth: photo.width,
        photoHeight: photo.height,
        zoom,
        offsetX: photoOffset.x,
        offsetY: photoOffset.y,
      });
      setPhotoOffset({ x: placement.offsetX, y: placement.offsetY });
    }
    setPhotoZoom(zoom);
  }

  function handlePhotoPointerDown(event) {
    if (!photo || photoControlsDisabled) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    photoDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startOffsetX: photoOffset.x,
      startOffsetY: photoOffset.y,
      scaleX: STORY_PHOTO_WIDTH / rect.width,
      scaleY: STORY_PHOTO_HEIGHT / rect.height,
    };
    event.preventDefault();
  }

  function handlePhotoPointerMove(event) {
    const drag = photoDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !photo) return;
    const placement = getCoverPlacement({
      photoWidth: photo.width,
      photoHeight: photo.height,
      zoom: photoZoom,
      offsetX: drag.startOffsetX + (event.clientX - drag.startX) * drag.scaleX,
      offsetY: drag.startOffsetY + (event.clientY - drag.startY) * drag.scaleY,
    });
    setPhotoOffset((previous) =>
      previous.x === placement.offsetX && previous.y === placement.offsetY
        ? previous
        : { x: placement.offsetX, y: placement.offsetY },
    );
    event.preventDefault();
  }

  function endPhotoDrag(event) {
    const drag = photoDragRef.current;
    if (!drag) return;
    if (event && event.pointerId !== drag.pointerId) return;
    photoDragRef.current = null;
    try {
      event?.currentTarget?.releasePointerCapture?.(drag.pointerId);
    } catch {
      // Pointer capture may already have been released.
    }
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

  function renderPartActions(index, total) {
    if (!(!inApp || (shareSingleCapable && !shareAllCapable))) return null;
    return (
      <div className="story-part-actions">
        {!inApp ? (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => downloadPart(index)}
            disabled={!previewReady || actionBusy !== null}
            aria-label={`Download part ${index + 1} of ${total}`}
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
            aria-label={`Share part ${index + 1} of ${total}`}
          >
            {actionBusy === `share-${index}` ? "Sharing…" : "Share"}
          </button>
        ) : null}
      </div>
    );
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
            {hasPhoto ? (
              photoLayersAvailable ? (
                pageCount > 1 ? (
                  <div className="story-preview-list">
                    {photoLayers.layers.map((layer, index) => (
                      <figure className="story-preview-part" key={index}>
                        <div className="story-preview-frame story-photo-frame">
                          <StoryPhotoStage
                            layer={layer}
                            photo={photo}
                            zoom={photoZoom}
                            offsetX={photoOffset.x}
                            offsetY={photoOffset.y}
                            boxScale={photoBoxScale}
                            dim={photoDim}
                            ariaLabel={`Story card part ${index + 1} of ${photoLayers.layers.length} with background photo; drag to reposition photo`}
                            onPointerDown={handlePhotoPointerDown}
                            onPointerMove={handlePhotoPointerMove}
                            onPointerUp={endPhotoDrag}
                            onPointerCancel={endPhotoDrag}
                          />
                        </div>
                        <figcaption className="story-preview-part-label">
                          Part {index + 1} of {photoLayers.layers.length}
                        </figcaption>
                        {renderPartActions(index, photoLayers.layers.length)}
                      </figure>
                    ))}
                  </div>
                ) : (
                  <div className="story-preview-frame story-photo-frame">
                    <StoryPhotoStage
                      layer={photoLayers.layers[0]}
                      photo={photo}
                      zoom={photoZoom}
                      offsetX={photoOffset.x}
                      offsetY={photoOffset.y}
                      boxScale={photoBoxScale}
                      dim={photoDim}
                      ariaLabel="Story card preview with background photo; drag to reposition photo"
                      onPointerDown={handlePhotoPointerDown}
                      onPointerMove={handlePhotoPointerMove}
                      onPointerUp={endPhotoDrag}
                      onPointerCancel={endPhotoDrag}
                    />
                  </div>
                )
              ) : (
                <div className="story-preview-frame">
                  {previewError ? (
                    <div className="story-preview-placeholder story-preview-error">
                      <span>Preview unavailable</span>
                    </div>
                  ) : (
                    <div className="story-preview-placeholder" aria-busy="true">
                      <span className="spinner" aria-hidden="true" />
                      <span>Preparing photo preview…</span>
                    </div>
                  )}
                </div>
              )
            ) : transparentPreviewVisible ? (
              pageCount > 1 ? (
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
                      {renderPartActions(index, previewUrls.length)}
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
              )
            ) : (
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
            )}

            {previewLoading && hasVisiblePreview ? (
              <div className="story-preview-updating" role="status">
                <span className="spinner" aria-hidden="true" />
                <span>Updating preview…</span>
              </div>
            ) : null}
            {hasVisiblePreview ? (
              <p className="hint story-preview-meta">
                {hasPhoto
                  ? pageCount > 1
                    ? `${pageCount} PNGs with background photo · 1080 × 1920`
                    : "PNG with background photo · 1080 × 1920"
                  : pageCount > 1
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

            <div className="story-photo-panel">
              <p className="story-photo-title">Background photo</p>
              <input
                ref={photoInputRef}
                className="story-file-input"
                type="file"
                accept="image/*"
                tabIndex={-1}
                aria-hidden="true"
                onChange={handlePhotoFile}
                disabled={photoControlsDisabled}
              />
              <div className="story-photo-buttons">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={openPhotoPicker}
                  disabled={photoControlsDisabled}
                  aria-busy={photoBusy || undefined}
                >
                  {photoBusy ? (
                    <>
                      <span className="spinner" aria-hidden="true" />
                      <span>Reading photo…</span>
                    </>
                  ) : (
                    <span>{hasPhoto ? "Change background photo" : "Add background photo"}</span>
                  )}
                </button>
                {hasPhoto ? (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={removePhoto}
                    disabled={photoControlsDisabled}
                  >
                    Remove photo
                  </button>
                ) : null}
              </div>
              {photoError ? (
                <p className="form-error" role="alert">
                  {photoError}
                </p>
              ) : null}
              {hasPhoto ? (
                <>
                  <p className="hint story-photo-hint">
                    Drag the photo to reposition it. Exports are 1080 × 1920 with the top and
                    bottom 250px kept clear.
                  </p>
                  <div className="story-photo-sliders">
                    <label className="story-slider-field">
                      <span className="story-slider-row">
                        <span>Photo zoom</span>
                        <span>{Math.round(photoZoom * 100)}%</span>
                      </span>
                      <input
                        type="range"
                        min={STORY_PHOTO_ZOOM.min}
                        max={STORY_PHOTO_ZOOM.max}
                        step={STORY_PHOTO_ZOOM.step}
                        value={photoZoom}
                        onChange={(event) => changePhotoZoom(event.target.value)}
                        disabled={photoControlsDisabled}
                      />
                    </label>
                    <label className="story-slider-field">
                      <span className="story-slider-row">
                        <span>Message box size</span>
                        <span>{Math.round(photoBoxScale * 100)}%</span>
                      </span>
                      <input
                        type="range"
                        min={STORY_PHOTO_BOX_SCALE.min}
                        max={STORY_PHOTO_BOX_SCALE.max}
                        step={STORY_PHOTO_BOX_SCALE.step}
                        value={photoBoxScale}
                        onChange={(event) =>
                          setPhotoBoxScale(clampBoxScale(event.target.value))
                        }
                        disabled={photoControlsDisabled}
                      />
                    </label>
                    <label className="story-slider-field">
                      <span className="story-slider-row">
                        <span>Photo dim</span>
                        <span>{Math.round(photoDim * 100)}%</span>
                      </span>
                      <input
                        type="range"
                        min={STORY_PHOTO_DIM.min}
                        max={STORY_PHOTO_DIM.max}
                        step={STORY_PHOTO_DIM.step}
                        value={photoDim}
                        onChange={(event) => setPhotoDim(clampPhotoDim(event.target.value))}
                        disabled={photoControlsDisabled}
                      />
                    </label>
                  </div>
                </>
              ) : null}
            </div>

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

            {showLongPressHint && hasVisiblePreview ? (
              <p className="story-save-hint" role="note">
                <strong>Long-press the image</strong> to save it to your photos, then share it to your
                story.
              </p>
            ) : null}

            <p className="hint story-privacy">
              Created on this device. Your message and any background photo are never uploaded or
              stored.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
