/**
 * Draw the story message box to a transparent PNG entirely in the browser.
 *
 * No message content leaves the page. The only network request is the same-origin
 * Gecret logo asset. Fonts are system fonts only (no web fonts).
 */
import { STORY_FONT_STACK, STORY_FONT_WEIGHT, layoutStoryCard } from "./storyLayout.js";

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

function drawLogo(ctx, logo, box) {
  ctx.save();
  roundedRectPath(ctx, box.x, box.y, box.size, box.size, box.radius);
  if (logo) {
    ctx.clip();
    ctx.drawImage(logo, box.x, box.y, box.size, box.size);
  } else {
    ctx.fillStyle = "#02dd82";
    ctx.fill();
    ctx.fillStyle = "#04211d";
    ctx.font = `700 ${Math.round(box.size * 0.58)}px ${STORY_FONT_STACK}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("G", box.x + box.size / 2, box.y + box.size / 2 + 3);
  }
  ctx.restore();
}

function drawMessageBox(ctx, story, logo) {
  const { width, height, radius, message } = story;

  ctx.clearRect(0, 0, width, height);

  // Fill only the rounded box. Pixels outside the corners stay fully transparent.
  ctx.save();
  const fill = ctx.createLinearGradient(0, 0, 0, height);
  fill.addColorStop(0, "#111821");
  fill.addColorStop(1, "#0a0e14");
  ctx.fillStyle = fill;
  roundedRectPath(ctx, 0, 0, width, height, radius);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = "#263243";
  ctx.lineWidth = 2;
  roundedRectPath(ctx, 1, 1, width - 2, height - 2, Math.max(0, radius - 1));
  ctx.stroke();
  ctx.restore();

  drawLogo(ctx, logo, story.logo);

  if (message.lines.length > 0) {
    ctx.save();
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#e6edf5";
    ctx.font = `${STORY_FONT_WEIGHT} ${message.fontSize}px ${STORY_FONT_STACK}`;
    let y = message.top;
    for (const line of message.lines) {
      const baseline = y + message.lineHeight / 2 + message.fontSize * 0.33;
      ctx.fillText(line.text, message.left, baseline);
      y += message.lineHeight;
    }
    ctx.restore();
  }
}

function createCanvasMeasure(ctx) {
  return (text, fontSize) => {
    ctx.font = `${STORY_FONT_WEIGHT} ${fontSize}px ${STORY_FONT_STACK}`;
    return ctx.measureText(text).width;
  };
}

/**
 * Render the message box to a transparent PNG Blob in the browser. Kept free of
 * network uploads: the message is only passed to local canvas text drawing.
 */
export async function createStoryCardBlob({ message }) {
  if (typeof document === "undefined") {
    throw new Error("Story cards can only be rendered in a browser.");
  }

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is unavailable.");

  const [logo] = await Promise.all([
    loadStoryLogo(),
    document.fonts && document.fonts.ready
      ? Promise.resolve(document.fonts.ready).catch(() => {})
      : Promise.resolve(),
  ]);

  const measure = createCanvasMeasure(ctx);
  const story = layoutStoryCard({ message, measure });

  // Setting the dimensions resets context state; drawMessageBox configures it again.
  canvas.width = story.width;
  canvas.height = story.height;
  drawMessageBox(ctx, story, logo);

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Couldn't encode the story image."));
    }, "image/png");
  });
}
