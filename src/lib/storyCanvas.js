/**
 * Draw the story message box to a transparent PNG entirely in the browser.
 *
 * No message content leaves the page. The only network request is the same-origin
 * Gecret logo asset and the self-hosted story fonts.
 */
import { loadStoryFonts } from "./storyFonts.js";
import {
  STORY_FONT_WEIGHT,
  STORY_SYSTEM_FONT_STACK,
  layoutStoryCard,
  layoutStoryParts,
  splitStoryMessage,
} from "./storyLayout.js";
import {
  STORY_PHOTO_BOX_LAYOUT_MAX_HEIGHT,
  STORY_PHOTO_BOX_LAYOUT_MAX_WIDTH,
  STORY_PHOTO_DIM,
  STORY_PHOTO_HEIGHT,
  STORY_PHOTO_WIDTH,
  getCoverPlacement,
  getPhotoBoxPlacement,
} from "./storyPhoto.js";
import { DEFAULT_STORY_THEME_ID, getStoryTheme } from "./storyThemes.js";

const LOGO_SRC = "/assets/gecret-logo-256.webp";
let logoPromise = null;

export function loadStoryLogo() {
  if (typeof Image === "undefined") return Promise.resolve(null);
  if (!logoPromise) {
    logoPromise = new Promise((resolve) => {
      const image = new Image();
      image.decoding = "async";
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = LOGO_SRC;
    });
  }
  return logoPromise;
}

function roundedRectPath(ctx, x, y, width, height, radius) {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function drawLogo(ctx, logo, box, theme, fontStack) {
  ctx.save();
  roundedRectPath(ctx, box.x, box.y, box.size, box.size, box.radius);
  if (logo) {
    ctx.clip();
    ctx.drawImage(logo, box.x, box.y, box.size, box.size);
  } else {
    ctx.fillStyle = "#02dd82";
    ctx.fill();
    ctx.fillStyle = "#04211d";
    // Weight 400 only: never synthesize a bold face for the fallback mark.
    ctx.font = `${STORY_FONT_WEIGHT} ${Math.round(box.size * 0.58)}px ${fontStack}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("G", box.x + box.size / 2, box.y + box.size / 2 + 3);
  }
  ctx.restore();

  // A small ring keeps the logo distinct on every background.
  ctx.save();
  ctx.strokeStyle = theme.logoRing;
  ctx.lineWidth = 3;
  roundedRectPath(
    ctx,
    box.x + 1.5,
    box.y + 1.5,
    box.size - 3,
    box.size - 3,
    Math.max(0, box.radius - 1.5),
  );
  ctx.stroke();
  ctx.restore();
}

function drawMarker(ctx, marker, theme, fontStack) {
  if (!marker) return;
  ctx.save();
  ctx.fillStyle = theme.marker;
  ctx.font = `${STORY_FONT_WEIGHT} ${marker.fontSize}px ${fontStack}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(marker.text, marker.x, marker.y);
  ctx.restore();
}

function drawStoryHeader(ctx, header, logo, theme, titleFont) {
  if (!header) return;
  const { title } = header;

  ctx.save();
  ctx.fillStyle = theme.text;
  ctx.font = `${titleFont.weight} ${title.fontSize}px ${titleFont.stack}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  let y = title.top;
  for (const line of title.lines) {
    const baseline = y + title.lineHeight / 2 + title.fontSize * 0.33;
    ctx.fillText(line.text, title.left, baseline);
    y += title.lineHeight;
  }
  ctx.restore();

  drawLogo(ctx, logo, header.logo, theme, titleFont.stack);
}

function fillGradientRegion(ctx, colors, top, height, width) {
  const stops = Array.isArray(colors) ? colors : [colors];
  const fill = ctx.createLinearGradient(0, top, 0, top + height);
  const lastStop = Math.max(1, stops.length - 1);
  stops.forEach((color, index) => {
    fill.addColorStop(index / lastStop, color);
  });
  ctx.fillStyle = fill;
  ctx.fillRect(0, top, width, height);
}

function drawMessageBox(ctx, story, logo, theme, fontStack, titleFont) {
  const { width, height, radius, message, header } = story;

  ctx.clearRect(0, 0, width, height);

  // Clip both background regions to the rounded outer box so the full-width
  // header/message edge never breaks the rounded corners or the transparency.
  ctx.save();
  roundedRectPath(ctx, 0, 0, width, height, radius);
  ctx.clip();
  const messageTop = header ? header.edge : 0;
  fillGradientRegion(ctx, theme.background, messageTop, height - messageTop, width);
  if (header) {
    fillGradientRegion(ctx, theme.headerBackground, 0, header.edge, width);
  }
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 2;
  roundedRectPath(ctx, 1, 1, width - 2, height - 2, Math.max(0, radius - 1));
  ctx.stroke();
  ctx.restore();

  drawStoryHeader(ctx, header, logo, theme, titleFont);
  drawMarker(ctx, story.marker, theme, fontStack);

  if (message.lines.length > 0) {
    ctx.save();
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = theme.text;
    ctx.font = `${STORY_FONT_WEIGHT} ${message.fontSize}px ${fontStack}`;
    let y = message.top;
    for (const line of message.lines) {
      const baseline = y + message.lineHeight / 2 + message.fontSize * 0.33;
      ctx.fillText(line.text, message.left, baseline);
      y += message.lineHeight;
    }
    ctx.restore();
  }
}

function createCanvasMeasure(ctx, fontStack, fontWeight = STORY_FONT_WEIGHT) {
  return (text, fontSize) => {
    ctx.font = `${fontWeight} ${fontSize}px ${fontStack}`;
    return ctx.measureText(text).width;
  };
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Couldn't encode the story image."));
    }, "image/png");
  });
}

async function prepareStory({ message, split, themeId, bounds = null }) {
  if (typeof document === "undefined") {
    throw new Error("Story cards can only be rendered in a browser.");
  }
  const theme = getStoryTheme(themeId);

  const measureCanvas = document.createElement("canvas");
  const measureCtx = measureCanvas.getContext("2d");
  if (!measureCtx) throw new Error("Canvas is unavailable.");

  // Await both message fonts before measuring, wrapping, splitting or drawing.
  const [fontResult, logo] = await Promise.all([
    loadStoryFonts(message),
    loadStoryLogo(),
    document.fonts && document.fonts.ready
      ? Promise.resolve(document.fonts.ready).catch(() => {})
      : Promise.resolve(),
  ]);

  const fontStack = fontResult.fontStack || STORY_SYSTEM_FONT_STACK;
  const titleFont = {
    stack: fontResult.titleFontStack || fontStack,
    weight: fontResult.titleFontWeight || STORY_FONT_WEIGHT,
  };
  const measure = createCanvasMeasure(measureCtx, fontStack, STORY_FONT_WEIGHT);
  const titleMeasure = createCanvasMeasure(measureCtx, titleFont.stack, titleFont.weight);
  const boundsOptions = bounds
    ? { maxWidth: bounds.maxWidth, maxHeight: bounds.maxHeight }
    : {};
  let stories;
  if (split) {
    const parts = splitStoryMessage(message);
    stories =
      parts.length > 1
        ? layoutStoryParts(parts, { measure, titleMeasure, ...boundsOptions })
        : [layoutStoryCard({ message, measure, titleMeasure, ...boundsOptions })];
  } else {
    stories = [layoutStoryCard({ message, measure, titleMeasure, ...boundsOptions })];
  }

  return { theme, fontStack, titleFont, logo, stories };
}

/**
 * Draw a pre-rendered transparent message-box layer over a cover-cropped photo,
 * dimming the photo slightly for readability. Coordinates are export pixels
 * (1080x1920); pass `scale` to draw a smaller preview canvas.
 */
export function drawPhotoComposition(
  ctx,
  {
    layer,
    photo,
    transform = {},
    boxScale = 1,
    dim = STORY_PHOTO_DIM.default,
    scale = 1,
  },
) {
  if (!ctx || !layer?.canvas || !photo?.source) {
    throw new Error("Missing photo composition input.");
  }
  const placement = getCoverPlacement({
    photoWidth: photo.width,
    photoHeight: photo.height,
    zoom: transform.zoom,
    offsetX: transform.offsetX,
    offsetY: transform.offsetY,
  });
  const box = getPhotoBoxPlacement(layer.width, layer.height, boxScale);
  const dark = clampDim(dim);

  ctx.save();
  ctx.scale(scale, scale);
  ctx.imageSmoothingEnabled = true;
  if ("imageSmoothingQuality" in ctx) ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, STORY_PHOTO_WIDTH, STORY_PHOTO_HEIGHT);
  ctx.drawImage(
    photo.source,
    placement.drawX,
    placement.drawY,
    placement.drawWidth,
    placement.drawHeight,
  );
  if (dark > 0) {
    ctx.fillStyle = `rgba(0, 0, 0, ${dark})`;
    ctx.fillRect(0, 0, STORY_PHOTO_WIDTH, STORY_PHOTO_HEIGHT);
  }
  ctx.drawImage(layer.canvas, box.x, box.y, box.width, box.height);
  ctx.restore();
}

function clampDim(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return STORY_PHOTO_DIM.default;
  return Math.min(STORY_PHOTO_DIM.max, Math.max(STORY_PHOTO_DIM.min, number));
}

/**
 * Prepare transparent message-box canvases sized for the taller photo safe area.
 * The returned canvases can be drawn repeatedly on a live preview while dragging,
 * then exported by createStoryPhotoBlobs.
 */
export async function createStoryPhotoLayers({
  message,
  split = false,
  themeId = DEFAULT_STORY_THEME_ID,
}) {
  const prepared = await prepareStory({
    message,
    split,
    themeId,
    bounds: {
      maxWidth: STORY_PHOTO_BOX_LAYOUT_MAX_WIDTH,
      maxHeight: STORY_PHOTO_BOX_LAYOUT_MAX_HEIGHT,
    },
  });

  const layers = [];
  for (const story of prepared.stories) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas is unavailable.");
    canvas.width = story.width;
    canvas.height = story.height;
    drawMessageBox(
      ctx,
      story,
      prepared.logo,
      prepared.theme,
      prepared.fontStack,
      prepared.titleFont,
    );
    layers.push({ canvas, width: story.width, height: story.height });
  }
  return layers;
}

/** Export each prepared message-box layer as a 1080x1920 PNG with its photo. */
export async function createStoryPhotoBlobs({
  layers,
  photo,
  transform = {},
  boxScale = 1,
  dim = STORY_PHOTO_DIM.default,
  shouldCancel = null,
}) {
  if (typeof document === "undefined") {
    throw new Error("Story cards can only be rendered in a browser.");
  }
  if (!Array.isArray(layers) || layers.length === 0) {
    throw new Error("Missing story layers.");
  }
  const isCancelled = typeof shouldCancel === "function" ? shouldCancel : () => false;
  const blobs = [];
  for (const layer of layers) {
    if (isCancelled()) return [];
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas is unavailable.");
    canvas.width = STORY_PHOTO_WIDTH;
    canvas.height = STORY_PHOTO_HEIGHT;
    drawPhotoComposition(ctx, { layer, photo, transform, boxScale, dim, scale: 1 });
    const blob = await canvasToBlob(canvas);
    if (isCancelled()) return [];
    blobs.push(blob);
  }
  return blobs;
}

/**
 * Render one normal message card, or all split parts when split is requested.
 * Without a photo this returns transparent PNG blobs of just the message box;
 * with a photo it returns 1080x1920 PNGs composed locally from the provided bitmap.
 * Kept free of network uploads: the message and photo are only drawn locally.
 */
export async function createStoryBlobs({
  message,
  split = false,
  themeId = DEFAULT_STORY_THEME_ID,
  photo = null,
  transform = {},
  boxScale = 1,
  dim = STORY_PHOTO_DIM.default,
}) {
  if (photo) {
    const layers = await createStoryPhotoLayers({ message, split, themeId });
    return createStoryPhotoBlobs({ layers, photo, transform, boxScale, dim });
  }

  const { theme, fontStack, titleFont, logo, stories } = await prepareStory({
    message,
    split,
    themeId,
  });

  const blobs = [];
  for (const story of stories) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas is unavailable.");

    // Setting the dimensions resets context state; drawMessageBox configures it again.
    canvas.width = story.width;
    canvas.height = story.height;
    drawMessageBox(ctx, story, logo, theme, fontStack, titleFont);
    blobs.push(await canvasToBlob(canvas));
  }
  return blobs;
}

/** Backwards-compatible single-card helper. */
export async function createStoryCardBlob({ message }) {
  const [blob] = await createStoryBlobs({ message });
  return blob;
}
