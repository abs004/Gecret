/**
 * Draw the story message box to a transparent PNG entirely in the browser.
 *
 * No message content leaves the page. The only network request is the same-origin
 * Gecret logo asset. Fonts are system fonts only (no web fonts).
 */
import { loadStoryFonts } from "./storyFonts.js";
import {
  STORY_FONT_WEIGHT,
  STORY_SYSTEM_FONT_STACK,
  layoutStoryCard,
  layoutStoryParts,
  splitStoryMessage,
} from "./storyLayout.js";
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

  // A small ring keeps the centred logo distinct on every background.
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

function drawMessageBox(ctx, story, logo, theme, fontStack) {
  const { width, height, radius, message } = story;

  ctx.clearRect(0, 0, width, height);

  // Fill only the rounded box. Pixels outside the corners stay fully transparent.
  ctx.save();
  const fill = ctx.createLinearGradient(0, 0, 0, height);
  const lastStop = Math.max(1, theme.background.length - 1);
  theme.background.forEach((color, index) => {
    fill.addColorStop(index / lastStop, color);
  });
  ctx.fillStyle = fill;
  roundedRectPath(ctx, 0, 0, width, height, radius);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 2;
  roundedRectPath(ctx, 1, 1, width - 2, height - 2, Math.max(0, radius - 1));
  ctx.stroke();
  ctx.restore();

  drawLogo(ctx, logo, story.logo, theme, fontStack);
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

function createCanvasMeasure(ctx, fontStack) {
  return (text, fontSize) => {
    ctx.font = `${STORY_FONT_WEIGHT} ${fontSize}px ${fontStack}`;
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

/**
 * Render one normal message card, or all split parts when split is requested.
 * Returns an array of transparent PNG Blobs. Kept free of network uploads: the
 * message is only passed to local canvas text drawing.
 */
export async function createStoryBlobs({
  message,
  split = false,
  themeId = DEFAULT_STORY_THEME_ID,
}) {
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
  const measure = createCanvasMeasure(measureCtx, fontStack);
  let stories;
  if (split) {
    const parts = splitStoryMessage(message);
    stories =
      parts.length > 1
        ? layoutStoryParts(parts, { measure })
        : [layoutStoryCard({ message, measure })];
  } else {
    stories = [layoutStoryCard({ message, measure })];
  }

  const blobs = [];
  for (const story of stories) {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas is unavailable.");

    // Setting the dimensions resets context state; drawMessageBox configures it again.
    canvas.width = story.width;
    canvas.height = story.height;
    drawMessageBox(ctx, story, logo, theme, fontStack);
    blobs.push(await canvasToBlob(canvas));
  }
  return blobs;
}

/** Backwards-compatible single-card helper. */
export async function createStoryCardBlob({ message }) {
  const [blob] = await createStoryBlobs({ message });
  return blob;
}
