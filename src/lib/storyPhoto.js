/**
 * Local-only story background photos.
 *
 * Everything here runs in the owner's browser. The selected file is decoded to an
 * in-memory bitmap/canvas, never uploaded, never written to storage and never
 * logged. The helpers that decide geometry are pure so they can be tested in Node.
 */

export const STORY_PHOTO_WIDTH = 1080;
export const STORY_PHOTO_HEIGHT = 1920;
export const STORY_PHOTO_SAFE_TOP = 250;
export const STORY_PHOTO_SAFE_BOTTOM = 250;
export const STORY_PHOTO_SAFE_HEIGHT = STORY_PHOTO_HEIGHT - STORY_PHOTO_SAFE_TOP - STORY_PHOTO_SAFE_BOTTOM;

export const STORY_PHOTO_ZOOM = Object.freeze({ min: 1, max: 3, default: 1, step: 0.01 });
export const STORY_PHOTO_BOX_SCALE = Object.freeze({
  min: 0.75,
  max: 1.15,
  default: 1,
  step: 0.01,
});
export const STORY_PHOTO_DIM = Object.freeze({ min: 0, max: 0.6, default: 0.25, step: 0.01 });

/** Largest decoded edge kept in memory after safely downscaling very large photos. */
export const STORY_PHOTO_MAX_EDGE = 2048;
export const STORY_PHOTO_MAX_FILE_BYTES = 50 * 1024 * 1024;

/**
 * Message-box layout bounds for photo exports. At the maximum box scale these
 * still fit inside 1080px width and the 1420px safe height (250px top/bottom clear).
 * The shared title minimum width in storyLayout still applies inside these bounds.
 */
export const STORY_PHOTO_BOX_LAYOUT_MAX_WIDTH = Math.floor(
  STORY_PHOTO_WIDTH / STORY_PHOTO_BOX_SCALE.max,
);
export const STORY_PHOTO_BOX_LAYOUT_MAX_HEIGHT = Math.floor(
  STORY_PHOTO_SAFE_HEIGHT / STORY_PHOTO_BOX_SCALE.max,
);

export const STORY_PHOTO_ERRORS = Object.freeze({
  unreadable: "Couldn't read this photo. Try a JPEG, PNG or WebP image.",
  heic: "Couldn't read this photo. HEIC images may not be supported in this browser - try a JPEG or PNG.",
  tooLarge: "This photo is too large. Choose an image under 50 MB.",
  unavailable: "Photos can't be processed in this browser.",
});

export class StoryPhotoError extends Error {
  constructor(code, message) {
    super(message || STORY_PHOTO_ERRORS[code] || STORY_PHOTO_ERRORS.unreadable);
    this.name = "StoryPhotoError";
    this.code = code;
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function clampPhotoZoom(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return STORY_PHOTO_ZOOM.default;
  return clamp(number, STORY_PHOTO_ZOOM.min, STORY_PHOTO_ZOOM.max);
}

export function clampBoxScale(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return STORY_PHOTO_BOX_SCALE.default;
  return clamp(number, STORY_PHOTO_BOX_SCALE.min, STORY_PHOTO_BOX_SCALE.max);
}

export function clampPhotoDim(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return STORY_PHOTO_DIM.default;
  return clamp(number, STORY_PHOTO_DIM.min, STORY_PHOTO_DIM.max);
}

/**
 * Cover-crop placement in export pixels. `offsetX`/`offsetY` move the photo
 * relative to the canvas centre and are always clamped so no edge is exposed.
 */
export function getCoverPlacement({
  photoWidth,
  photoHeight,
  zoom = STORY_PHOTO_ZOOM.default,
  offsetX = 0,
  offsetY = 0,
  canvasWidth = STORY_PHOTO_WIDTH,
  canvasHeight = STORY_PHOTO_HEIGHT,
}) {
  if (
    !(photoWidth > 0) ||
    !(photoHeight > 0) ||
    !(canvasWidth > 0) ||
    !(canvasHeight > 0) ||
    !Number.isFinite(photoWidth) ||
    !Number.isFinite(photoHeight) ||
    !Number.isFinite(canvasWidth) ||
    !Number.isFinite(canvasHeight)
  ) {
    throw new RangeError("Invalid photo or canvas dimensions.");
  }

  const zoomFactor = clampPhotoZoom(zoom);
  const baseScale = Math.max(canvasWidth / photoWidth, canvasHeight / photoHeight);
  const scale = baseScale * zoomFactor;
  const drawWidth = photoWidth * scale;
  const drawHeight = photoHeight * scale;
  const maxOffsetX = Math.max(0, (drawWidth - canvasWidth) / 2);
  const maxOffsetY = Math.max(0, (drawHeight - canvasHeight) / 2);
  const clampedX = clamp(Number.isFinite(offsetX) ? offsetX : 0, -maxOffsetX, maxOffsetX);
  const clampedY = clamp(Number.isFinite(offsetY) ? offsetY : 0, -maxOffsetY, maxOffsetY);
  const safeOffsetX = clampedX === 0 ? 0 : clampedX;
  const safeOffsetY = clampedY === 0 ? 0 : clampedY;
  const centeredX = (canvasWidth - drawWidth) / 2 + safeOffsetX;
  const centeredY = (canvasHeight - drawHeight) / 2 + safeOffsetY;

  return {
    scale,
    drawWidth,
    drawHeight,
    drawX: centeredX === 0 ? 0 : centeredX,
    drawY: centeredY === 0 ? 0 : centeredY,
    offsetX: safeOffsetX,
    offsetY: safeOffsetY,
    maxOffsetX,
    maxOffsetY,
  };
}

/** Placement of the message box, centred and kept inside the safe area. */
export function getPhotoBoxPlacement(
  width,
  height,
  boxScale = STORY_PHOTO_BOX_SCALE.default,
  canvasWidth = STORY_PHOTO_WIDTH,
  canvasHeight = STORY_PHOTO_HEIGHT,
) {
  if (
    !(width > 0) ||
    !(height > 0) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !(canvasWidth > 0) ||
    !(canvasHeight > 0)
  ) {
    throw new RangeError("Invalid message box dimensions.");
  }

  const safeHeight = Math.max(1, canvasHeight - STORY_PHOTO_SAFE_TOP - STORY_PHOTO_SAFE_BOTTOM);
  const fitScale = Math.min(canvasWidth / width, safeHeight / height);
  const scale = Math.min(clampBoxScale(boxScale), fitScale);
  const scaledWidth = width * scale;
  const scaledHeight = height * scale;
  const x = (canvasWidth - scaledWidth) / 2;
  const y = STORY_PHOTO_SAFE_TOP + (safeHeight - scaledHeight) / 2;

  return {
    scale,
    x,
    y,
    width: scaledWidth,
    height: scaledHeight,
    top: y,
    bottom: y + scaledHeight,
  };
}

/** Preserve aspect ratio while downscaling the longest edge to maxEdge. */
export function getDownscaledDimensions(width, height, maxEdge = STORY_PHOTO_MAX_EDGE) {
  if (
    !(width > 0) ||
    !(height > 0) ||
    !(maxEdge > 0) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !Number.isFinite(maxEdge)
  ) {
    throw new RangeError("Invalid image dimensions.");
  }

  const longest = Math.max(width, height);
  if (longest <= maxEdge) {
    return { width: Math.round(width), height: Math.round(height), scaled: false };
  }
  const ratio = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
    scaled: true,
  };
}

export function isHeicFile(file) {
  if (!file) return false;
  const type = typeof file.type === "string" ? file.type.toLowerCase() : "";
  const name = typeof file.name === "string" ? file.name.toLowerCase() : "";
  return /image\/hei[cf]/.test(type) || /\.(heic|heif)$/.test(name);
}

export function formatPhotoLoadError(error, file = null) {
  if (error && error.code && STORY_PHOTO_ERRORS[error.code]) {
    return STORY_PHOTO_ERRORS[error.code];
  }
  if (isHeicFile(file)) return STORY_PHOTO_ERRORS.heic;
  return STORY_PHOTO_ERRORS.unreadable;
}

async function decodeWithImageElement(file, env) {
  const ImageCtor = env.Image ?? globalThis.Image;
  const urlApi = env.URL ?? globalThis.URL;
  if (typeof ImageCtor !== "function" || !urlApi?.createObjectURL) {
    throw new Error("Image decoding unavailable");
  }
  const url = urlApi.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const image = new ImageCtor();
      image.decoding = "async";
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Image decoding failed"));
      image.src = url;
    });
  } finally {
    urlApi.revokeObjectURL?.(url);
  }
}

async function decodeSource(file, env) {
  const createBitmap =
    env.createImageBitmap !== undefined ? env.createImageBitmap : globalThis.createImageBitmap;

  if (typeof createBitmap === "function") {
    try {
      // Decode with EXIF orientation applied before any canvas draw.
      return await createBitmap(file, { imageOrientation: "from-image" });
    } catch {
      // Fall through to an HTMLImageElement, which applies EXIF orientation in
      // modern browsers and covers browsers without createImageBitmap options.
    }
  }
  return decodeWithImageElement(file, env);
}

/**
 * Decode a local image file, apply EXIF rotation, and downscale huge photos to a
 * safe maximum edge. Returns a canvas/bitmap source that the renderer can draw.
 */
export async function loadStoryPhoto(file, env = {}) {
  if (!file) throw new StoryPhotoError("unreadable");
  if (Number.isFinite(file.size) && file.size > STORY_PHOTO_MAX_FILE_BYTES) {
    throw new StoryPhotoError("tooLarge");
  }

  let decoded = null;
  try {
    decoded = await decodeSource(file, env);
    if (!decoded || !(decoded.width > 0) || !(decoded.height > 0)) {
      throw new Error("Invalid decoded image");
    }

    const dimensions = getDownscaledDimensions(decoded.width, decoded.height);
    if (!dimensions.scaled) {
      return {
        source: decoded,
        width: dimensions.width,
        height: dimensions.height,
        dispose() {
          if (typeof decoded.close === "function") decoded.close();
          else if (typeof decoded.src === "string") decoded.src = "";
        },
      };
    }

    const createElement =
      env.createElement ??
      (typeof document !== "undefined" ? document.createElement.bind(document) : null);
    if (typeof createElement !== "function") {
      throw new StoryPhotoError("unavailable");
    }

    const canvas = createElement("canvas");
    canvas.width = dimensions.width;
    canvas.height = dimensions.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new StoryPhotoError("unavailable");
    if ("imageSmoothingQuality" in ctx) ctx.imageSmoothingQuality = "high";
    ctx.drawImage(decoded, 0, 0, dimensions.width, dimensions.height);
    if (typeof decoded.close === "function") decoded.close();

    return {
      source: canvas,
      width: dimensions.width,
      height: dimensions.height,
      dispose() {
        canvas.width = 0;
        canvas.height = 0;
      },
    };
  } catch (error) {
    if (decoded && typeof decoded.close === "function") decoded.close();
    if (error instanceof StoryPhotoError) throw error;
    const code = isHeicFile(file) ? "heic" : "unreadable";
    throw new StoryPhotoError(code);
  }
}
