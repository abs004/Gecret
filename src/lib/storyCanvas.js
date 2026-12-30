/**
 * Draw the 1080x1920 story card PNG entirely in the browser.
 *
 * No message or reply content leaves the page. The only network request is the
 * same-origin Gecret logo asset. Fonts are system fonts only (no web fonts).
 */
import {
  STORY_FONT_STACK,
  STORY_FONT_WEIGHT,
  STORY_GEOMETRY,
  formatStoryLink,
  layoutStoryCard,
} from "./storyLayout.js";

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
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function drawBackground(ctx) {
  const { width, height } = STORY_GEOMETRY;
  const base = ctx.createLinearGradient(0, 0, 0, height);
  base.addColorStop(0, "#0a0e14");
  base.addColorStop(0.55, "#090b0f");
  base.addColorStop(1, "#070a0e");
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, width, height);

  const glow = ctx.createRadialGradient(190, 170, 0, 190, 170, 660);
  glow.addColorStop(0, "rgba(2, 221, 130, 0.20)");
  glow.addColorStop(0.5, "rgba(2, 221, 130, 0.05)");
  glow.addColorStop(1, "rgba(2, 221, 130, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  const bottomGlow = ctx.createRadialGradient(930, 1740, 0, 930, 1740, 560);
  bottomGlow.addColorStop(0, "rgba(2, 221, 130, 0.10)");
  bottomGlow.addColorStop(1, "rgba(2, 221, 130, 0)");
  ctx.fillStyle = bottomGlow;
  ctx.fillRect(0, 0, width, height);
}

function drawHeader(ctx, logo) {
  const { header } = STORY_GEOMETRY;

  if (logo) {
    ctx.save();
    roundedRectPath(ctx, header.logoX, header.logoY, header.logoSize, header.logoSize, 24);
    ctx.clip();
    ctx.drawImage(logo, header.logoX, header.logoY, header.logoSize, header.logoSize);
    ctx.restore();
  } else {
    ctx.save();
    roundedRectPath(ctx, header.logoX, header.logoY, header.logoSize, header.logoSize, 24);
    ctx.fillStyle = "#02dd82";
    ctx.fill();
    ctx.fillStyle = "#04211d";
    ctx.font = `700 58px ${STORY_FONT_STACK}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("G", header.logoX + header.logoSize / 2, header.logoY + header.logoSize / 2 + 3);
    ctx.restore();
  }

  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#e6edf5";
  ctx.font = `700 54px ${STORY_FONT_STACK}`;
  ctx.fillText("Gecret", header.brandX, header.brandBaseline);
  ctx.fillStyle = "#94a1b2";
  ctx.font = `500 24px ${STORY_FONT_STACK}`;
  ctx.fillText("Anonymous message", header.brandX, header.taglineBaseline);
  ctx.restore();
}

function drawStoryCard(ctx, story) {
  const { card } = STORY_GEOMETRY;
  const { message, reply, dividerY } = story;

  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
  ctx.shadowBlur = 46;
  ctx.shadowOffsetY = 20;
  const fill = ctx.createLinearGradient(card.x, card.y, card.x, card.y + card.height);
  fill.addColorStop(0, "#111821");
  fill.addColorStop(1, "#0a0e14");
  ctx.fillStyle = fill;
  roundedRectPath(ctx, card.x, card.y, card.width, card.height, card.radius);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = "#1f2937";
  ctx.lineWidth = 2;
  roundedRectPath(ctx, card.x, card.y, card.width, card.height, card.radius);
  ctx.stroke();

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#02dd82";
  ctx.font = `700 ${STORY_GEOMETRY.messageLabel.fontSize}px ${STORY_FONT_STACK}`;
  ctx.fillText("MESSAGE", story.innerX, story.messageLabelBaseline);

  if (message.lines.length > 0) {
    ctx.fillStyle = "#e6edf5";
    ctx.font = `${STORY_FONT_WEIGHT} ${message.fontSize}px ${STORY_FONT_STACK}`;
    let y = message.top;
    for (const line of message.lines) {
      const baseline = y + message.lineHeight / 2 + message.fontSize * 0.33;
      ctx.fillText(line.text, message.left, baseline);
      y += message.lineHeight;
    }
  }

  if (reply) {
    ctx.strokeStyle = "#1f2937";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(story.innerX, dividerY);
    ctx.lineTo(story.innerX + story.innerWidth, dividerY);
    ctx.stroke();

    ctx.fillStyle = "#02dd82";
    ctx.font = `700 ${STORY_GEOMETRY.reply.labelFontSize}px ${STORY_FONT_STACK}`;
    ctx.fillText("OWNER'S REPLY", story.innerX, reply.labelBaseline);

    ctx.fillStyle = "#d7e0ea";
    ctx.font = `500 ${reply.fontSize}px ${STORY_FONT_STACK}`;
    let y = reply.top;
    for (const line of reply.lines) {
      const baseline = y + reply.lineHeight / 2 + reply.fontSize * 0.33;
      ctx.fillText(line.text, reply.left, baseline);
      y += reply.lineHeight;
    }
  }

  ctx.restore();
}

function drawFooter(ctx, handle, origin) {
  const { footer } = STORY_GEOMETRY;

  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.4)";
  ctx.shadowBlur = 30;
  ctx.shadowOffsetY = 12;
  const fill = ctx.createLinearGradient(footer.x, footer.y, footer.x, footer.y + footer.height);
  fill.addColorStop(0, "#0d131a");
  fill.addColorStop(1, "#0a0e14");
  ctx.fillStyle = fill;
  roundedRectPath(ctx, footer.x, footer.y, footer.width, footer.height, footer.radius);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = "rgba(2, 221, 130, 0.35)";
  ctx.lineWidth = 2;
  roundedRectPath(ctx, footer.x, footer.y, footer.width, footer.height, footer.radius);
  ctx.stroke();

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#02dd82";
  ctx.font = `700 22px ${STORY_FONT_STACK}`;
  ctx.fillText("SEND ME AN ANONYMOUS MESSAGE", footer.x + footer.paddingX, footer.labelBaseline);

  const linkText = formatStoryLink(origin, handle);
  const maxLinkWidth = footer.width - footer.paddingX * 2;
  let linkFontSize = 38;
  while (linkFontSize > 18) {
    ctx.font = `700 ${linkFontSize}px ${STORY_FONT_STACK}`;
    if (ctx.measureText(linkText).width <= maxLinkWidth) break;
    linkFontSize -= 1;
  }
  ctx.fillStyle = "#e6edf5";
  ctx.font = `700 ${linkFontSize}px ${STORY_FONT_STACK}`;
  ctx.fillText(linkText, footer.x + footer.paddingX, footer.linkBaseline);
  ctx.restore();
}

function createCanvasMeasure(ctx) {
  return (text, fontSize) => {
    ctx.font = `${STORY_FONT_WEIGHT} ${fontSize}px ${STORY_FONT_STACK}`;
    return ctx.measureText(text).width;
  };
}

/**
 * Render the story card to a PNG Blob in the browser. Kept free of any network
 * upload: the message and reply are only passed to canvas text drawing.
 */
export async function createStoryCardBlob({ message, reply = "", handle, origin }) {
  if (typeof document === "undefined") {
    throw new Error("Story cards can only be rendered in a browser.");
  }

  const canvas = document.createElement("canvas");
  canvas.width = STORY_GEOMETRY.width;
  canvas.height = STORY_GEOMETRY.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is unavailable.");

  const [logo] = await Promise.all([
    loadStoryLogo(),
    document.fonts && document.fonts.ready
      ? Promise.resolve(document.fonts.ready).catch(() => {})
      : Promise.resolve(),
  ]);

  const measure = createCanvasMeasure(ctx);
  const story = layoutStoryCard({ message, reply, measure });

  drawBackground(ctx);
  drawHeader(ctx, logo);
  drawStoryCard(ctx, story);
  drawFooter(ctx, handle, origin);

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Couldn't encode the story image."));
    }, "image/png");
  });
}
