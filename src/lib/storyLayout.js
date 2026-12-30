/**
 * Pure text layout for the 1080x1920 story card.
 *
 * Canvas drawing lives in storyCanvas.js; this module has no DOM dependency so the
 * wrapping and auto-sizing rules can be unit tested in Node.
 */

export const STORY_WIDTH = 1080;
export const STORY_HEIGHT = 1920;
export const STORY_SAFE_TOP = 250;
export const STORY_SAFE_BOTTOM = STORY_HEIGHT - 250;
export const STORY_FONT_STACK =
  'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Noto Sans Malayalam", sans-serif';
export const STORY_FONT_WEIGHT = 600;
export const STORY_REPLY_MAX_CHARS = 280;

export const STORY_GEOMETRY = Object.freeze({
  width: STORY_WIDTH,
  height: STORY_HEIGHT,
  safeTop: STORY_SAFE_TOP,
  safeBottom: STORY_SAFE_BOTTOM,
  marginX: 72,
  header: Object.freeze({
    logoX: 76,
    logoY: 272,
    logoSize: 100,
    brandX: 200,
    brandBaseline: 328,
    taglineBaseline: 366,
  }),
  card: Object.freeze({
    x: 72,
    y: 406,
    width: 936,
    height: 1064,
    radius: 48,
    padding: 52,
  }),
  footer: Object.freeze({
    x: 72,
    y: 1504,
    width: 936,
    height: 136,
    radius: 36,
    paddingX: 36,
    labelBaseline: 1548,
    linkBaseline: 1602,
  }),
  messageLabel: Object.freeze({
    top: 458,
    height: 28,
    fontSize: 22,
    baseline: 480,
    gap: 20,
  }),
  message: Object.freeze({
    top: 506,
    maxFontSize: 60,
    minFontSize: 10,
    lineHeightRatio: 1.32,
  }),
  reply: Object.freeze({
    labelHeight: 24,
    labelFontSize: 20,
    labelGap: 10,
    dividerGapAbove: 24,
    dividerGapBelow: 18,
    maxHeight: 300,
    maxFontSize: 34,
    minFontSize: 10,
    lineHeightRatio: 1.35,
  }),
});

const EPSILON = 0.01;
const WHITESPACE_RE = /^\s+$/u;
const TRAILING_WHITESPACE_RE = /\s+$/;

let graphemeSegmenter = null;

function getGraphemeSegmenter() {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    if (!graphemeSegmenter) {
      graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    }
    return graphemeSegmenter;
  }
  return null;
}

/** Split text into user-perceived characters using Intl.Segmenter. */
export function segmentGraphemes(text) {
  if (typeof text !== "string" || text.length === 0) return [];
  const segmenter = getGraphemeSegmenter();
  if (!segmenter) return Array.from(text);
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

function normalizeText(text) {
  if (typeof text !== "string") return "";
  return text.replace(/\r\n?/g, "\n").trim();
}

function trimLine(line) {
  return line.replace(/^\s+/u, "").replace(TRAILING_WHITESPACE_RE, "");
}

function wrapHardLine(line, { maxWidth, fontSize, measure }) {
  const trimmed = trimLine(line);
  if (!trimmed) return [{ text: "", width: 0 }];

  const graphemes = segmentGraphemes(trimmed);
  const words = [];
  let word = [];

  for (const grapheme of graphemes) {
    if (WHITESPACE_RE.test(grapheme)) {
      if (word.length > 0) {
        words.push(word);
        word = [];
      }
    } else {
      word.push(grapheme);
    }
  }
  if (word.length > 0) words.push(word);
  if (words.length === 0) return [{ text: "", width: 0 }];

  const lines = [];
  let currentText = "";
  let currentWidth = 0;
  const spaceWidth = measure(" ", fontSize);

  function pushLine() {
    lines.push({ text: currentText, width: currentWidth });
    currentText = "";
    currentWidth = 0;
  }

  for (const wordGraphemes of words) {
    const wordText = wordGraphemes.join("");
    const wordWidth = measure(wordText, fontSize);
    const separatorWidth = currentText ? spaceWidth : 0;

    if (currentText && currentWidth + separatorWidth + wordWidth <= maxWidth + EPSILON) {
      currentText += ` ${wordText}`;
      currentWidth += separatorWidth + wordWidth;
      continue;
    }

    if (wordWidth <= maxWidth + EPSILON) {
      if (currentText) pushLine();
      currentText = wordText;
      currentWidth = wordWidth;
      continue;
    }

    // A single word is wider than the line. Move to a fresh line and split it at
    // grapheme boundaries, never inside a Grapheme_Cluster_Boundary sequence.
    if (currentText) pushLine();
    for (const grapheme of wordGraphemes) {
      const graphemeWidth = measure(grapheme, fontSize);
      if (currentText && currentWidth + graphemeWidth > maxWidth + EPSILON) {
        pushLine();
      }
      currentText += grapheme;
      currentWidth += graphemeWidth;
    }
  }

  if (currentText || lines.length === 0) pushLine();
  return lines;
}

/**
 * Wrap text at word boundaries, breaking very long words at grapheme boundaries.
 * Hard line breaks and blank lines are preserved.
 */
export function wrapText(text, { maxWidth, fontSize, measure }) {
  const normalized = normalizeText(text);
  if (!normalized) return [];
  const hardLines = normalized.split("\n");
  const lines = [];
  for (const hardLine of hardLines) {
    lines.push(...wrapHardLine(hardLine, { maxWidth, fontSize, measure }));
  }
  return lines;
}

/**
 * Pick the largest font size (down to minFontSize) whose wrapped text fits maxHeight.
 * Returns the layout at minFontSize if even that would overflow, so the caller never
 * drops or truncates text.
 */
export function layoutFittedText(
  text,
  {
    maxWidth,
    maxHeight,
    maxFontSize,
    minFontSize,
    lineHeightRatio,
    measure,
  },
) {
  const normalized = normalizeText(text);
  if (!normalized) {
    const fontSize = maxFontSize;
    const lineHeight = Math.round(fontSize * lineHeightRatio);
    return { lines: [], fontSize, lineHeight, height: 0, fits: true };
  }

  let last = null;
  for (let fontSize = maxFontSize; fontSize >= minFontSize; fontSize -= 1) {
    const lineHeight = Math.round(fontSize * lineHeightRatio);
    const lines = wrapText(normalized, { maxWidth, fontSize, measure });
    const height = lines.length * lineHeight;
    const fits = height <= maxHeight + EPSILON;
    last = { lines, fontSize, lineHeight, height, fits };
    if (fits) return last;
  }
  return last;
}

/**
 * Lay out the message and optional reply inside the story card. All coordinates are
 * canvas pixels; important content is kept inside the 250px top/bottom story safe area.
 */
export function layoutStoryCard({ message, reply = "", measure }) {
  const { card, messageLabel, message: messageSpec, reply: replySpec } = STORY_GEOMETRY;
  const innerX = card.x + card.padding;
  const innerWidth = card.width - card.padding * 2;
  const innerTop = card.y + card.padding;
  const innerBottom = card.y + card.height - card.padding;
  const messageTop = innerTop + messageLabel.height + messageLabel.gap;

  const normalizedReply = normalizeText(reply);
  let replyLayout = null;
  let dividerY = null;
  let replyLabelTop = null;
  let replyLabelBaseline = null;
  let replyTextTop = null;
  let messageMaxHeight = innerBottom - messageTop;

  if (normalizedReply) {
    const fittedReply = layoutFittedText(normalizedReply, {
      maxWidth: innerWidth,
      maxHeight: replySpec.maxHeight,
      maxFontSize: replySpec.maxFontSize,
      minFontSize: replySpec.minFontSize,
      lineHeightRatio: replySpec.lineHeightRatio,
      measure,
    });
    const replyLabelHeight = replySpec.labelHeight;
    replyTextTop = innerBottom - fittedReply.height;
    replyLabelTop = replyTextTop - replySpec.labelGap - replyLabelHeight;
    replyLabelBaseline = replyLabelTop + replyLabelHeight / 2 + replySpec.labelFontSize * 0.33;
    dividerY = replyLabelTop - replySpec.dividerGapAbove;
    const messageBottom = dividerY - replySpec.dividerGapBelow;
    messageMaxHeight = messageBottom - messageTop;
    replyLayout = {
      ...fittedReply,
      top: replyTextTop,
      left: innerX,
      maxWidth: innerWidth,
      maxHeight: replySpec.maxHeight,
      labelTop: replyLabelTop,
      labelBaseline: replyLabelBaseline,
    };
  }

  const fittedMessage = layoutFittedText(normalizeText(message), {
    maxWidth: innerWidth,
    maxHeight: messageMaxHeight,
    maxFontSize: messageSpec.maxFontSize,
    minFontSize: messageSpec.minFontSize,
    lineHeightRatio: messageSpec.lineHeightRatio,
    measure,
  });

  return {
    innerX,
    innerWidth,
    innerTop,
    innerBottom,
    messageLabelTop: innerTop,
    messageLabelBaseline: innerTop + messageLabel.height / 2 + messageLabel.fontSize * 0.33,
    message: {
      ...fittedMessage,
      top: messageTop,
      left: innerX,
      maxWidth: innerWidth,
      maxHeight: messageMaxHeight,
    },
    reply: replyLayout,
    dividerY,
    fits: fittedMessage.fits && (!replyLayout || replyLayout.fits),
  };
}

/** Short display form of the owner's public send link for the footer of the card. */
export function formatStoryLink(origin, handle) {
  const base = String(origin || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/u, "");
  const safeHandle = String(handle || "").trim();
  return base ? `${base}/to/${safeHandle}` : `/to/${safeHandle}`;
}
