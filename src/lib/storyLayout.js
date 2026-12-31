/**
 * Pure text layout for the transparent story message box.
 *
 * Canvas drawing lives in storyCanvas.js; this module has no DOM dependency so the
 * wrapping, auto-sizing and variable box geometry can be unit tested in Node.
 */

export const STORY_FONT_STACK =
  'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Noto Sans Malayalam", sans-serif';
export const STORY_FONT_WEIGHT = 600;

export const STORY_GEOMETRY = Object.freeze({
  maxWidth: 1080,
  minWidth: 480,
  maxHeight: 1920,
  /** Maximum height as a fraction of width: at most 9:16 portrait. */
  maxHeightRatio: 16 / 9,
  padding: 56,
  radius: 64,
  logo: Object.freeze({
    size: 64,
    radius: 18,
    gap: 28,
  }),
  message: Object.freeze({
    maxFontSize: 60,
    minFontSize: 28,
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

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function maxBoxHeightForWidth(width) {
  const { maxHeight, maxHeightRatio } = STORY_GEOMETRY;
  return Math.min(maxHeight, Math.floor(width * maxHeightRatio));
}

/**
 * Lay out a compact, variable-size message box. The canvas has no outer background:
 * its width/height are the box dimensions, and only pixels inside the rounded corners
 * are opaque. Short messages get a narrower box; tall content widens up to maxWidth
 * before the font auto-shrinks so the height never exceeds a 9:16 portrait ratio.
 */
export function layoutStoryCard({ message, measure }) {
  const {
    padding,
    radius,
    logo: logoSpec,
    message: messageSpec,
    minWidth,
    maxWidth,
    maxHeightRatio,
  } = STORY_GEOMETRY;

  const normalized = normalizeText(message);
  // Measure each hard line without wrapping to find a natural content width.
  const unwrapped = normalized
    ? wrapText(normalized, { maxWidth: 1e9, fontSize: messageSpec.maxFontSize, measure })
    : [];
  const naturalLineWidth = unwrapped.reduce((max, line) => Math.max(max, line.width), 0);
  const hasText = unwrapped.length > 0;

  let width = Math.round(clamp(Math.ceil(naturalLineWidth + padding * 2), minWidth, maxWidth));

  // If a multi-line message would be taller than its narrow box allows, widen the box
  // (up to maxWidth) before shrinking the font.
  const maxLineHeight = Math.round(messageSpec.maxFontSize * messageSpec.lineHeightRatio);
  const heightAtMaxFont = hasText
    ? padding * 2 + logoSpec.size + logoSpec.gap + unwrapped.length * maxLineHeight
    : padding * 2 + logoSpec.size;
  if (width < maxWidth && heightAtMaxFont > maxBoxHeightForWidth(width)) {
    width = Math.min(maxWidth, Math.max(width, Math.ceil(heightAtMaxFont / maxHeightRatio)));
  }

  const maxHeight = maxBoxHeightForWidth(width);
  const contentWidth = width - padding * 2;
  const textGap = hasText ? logoSpec.gap : 0;
  const textTop = padding + logoSpec.size + textGap;
  const availableTextHeight = maxHeight - textTop - padding;

  let fittedMessage = layoutFittedText(normalized, {
    maxWidth: contentWidth,
    maxHeight: availableTextHeight,
    maxFontSize: messageSpec.maxFontSize,
    minFontSize: messageSpec.minFontSize,
    lineHeightRatio: messageSpec.lineHeightRatio,
    measure,
  });

  // Emergency fallback for pathological input (for example, dozens of short hard
  // lines): keep shrinking rather than overflowing or cutting text off. Normal
  // messages stay at or above messageSpec.minFontSize.
  if (!fittedMessage.fits) {
    fittedMessage = layoutFittedText(normalized, {
      maxWidth: contentWidth,
      maxHeight: availableTextHeight,
      maxFontSize: fittedMessage.fontSize,
      minFontSize: 10,
      lineHeightRatio: messageSpec.lineHeightRatio,
      measure,
    });
  }

  const height = Math.ceil(textTop + fittedMessage.height + padding);

  return {
    width,
    height,
    padding,
    radius,
    contentWidth,
    maxHeight,
    logo: {
      x: width - padding - logoSpec.size,
      y: padding,
      size: logoSpec.size,
      radius: logoSpec.radius,
    },
    message: {
      ...fittedMessage,
      top: textTop,
      left: padding,
      maxWidth: contentWidth,
      maxHeight: availableTextHeight,
    },
    fits: fittedMessage.fits,
  };
}
