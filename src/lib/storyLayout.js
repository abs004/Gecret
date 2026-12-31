/**
 * Pure text layout for the transparent story message box.
 *
 * Canvas drawing lives in storyCanvas.js; this module has no DOM dependency so the
 * wrapping, auto-sizing and variable box geometry can be unit tested in Node.
 */

export const STORY_LATIN_FONT_FAMILY = "Fredoka";
export const STORY_MALAYALAM_FONT_FAMILY = "Baloo Chettan 2";
export const STORY_TITLE_FONT_FAMILY = "Poppins";
export const STORY_SYSTEM_FONT_STACK =
  'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Noto Sans Malayalam", "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
export const STORY_FONT_STACK = `"${STORY_LATIN_FONT_FAMILY}", "${STORY_MALAYALAM_FONT_FAMILY}", ${STORY_SYSTEM_FONT_STACK}`;
export const STORY_FONT_WEIGHT = 400;
export const STORY_TITLE_FONT_STACK = `"${STORY_TITLE_FONT_FAMILY}", ${STORY_FONT_STACK}`;
export const STORY_TITLE_FONT_WEIGHT = 600;
export const STORY_HEADER_TITLE = "Send me anonymous messages";

export const STORY_GEOMETRY = Object.freeze({
  maxWidth: 1080,
  minWidth: 480,
  maxHeight: 1920,
  /** Maximum height as a fraction of width: at most 9:16 portrait. */
  maxHeightRatio: 16 / 9,
  padding: 56,
  radius: 64,
  header: Object.freeze({
    titleFontSize: 40,
    titleLineHeightRatio: 1.3,
    // Equal to the card padding so the message block stays vertically balanced
    // inside the message area on short cards and split parts.
    messageGap: 56,
  }),
  marker: Object.freeze({
    fontSize: 24,
  }),
  message: Object.freeze({
    maxFontSize: 60,
    minFontSize: 28,
    // Baloo Chettan 2's natural line box is ~1.47em; keep extra breathing room
    // for Malayalam marks and emoji fallbacks so lines never clip.
    lineHeightRatio: 1.5,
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

function maxBoxHeightForWidth(width, maxHeight = STORY_GEOMETRY.maxHeight) {
  const { maxHeightRatio } = STORY_GEOMETRY;
  return Math.min(maxHeight, Math.floor(width * maxHeightRatio));
}

function titleWidthAt(titleMeasure, fontSize) {
  const width = titleMeasure(STORY_HEADER_TITLE, fontSize);
  return Number.isFinite(width) && width > 0 ? width : 0;
}

/**
 * Smallest card width that fits the full title on one line at its preferred size
 * with even padding. Never exceeds the caller's maxWidth; when the bounds are
 * narrower than the title, layoutStoryHeader reduces the title size instead.
 */
function storyMinWidth({ maxWidth, titleMeasure }) {
  const { minWidth, padding, header: headerSpec } = STORY_GEOMETRY;
  const baseMinWidth = Math.min(minWidth, maxWidth);
  const titleMinWidth = Math.ceil(
    titleWidthAt(titleMeasure, headerSpec.titleFontSize) + padding * 2,
  );
  return Math.min(maxWidth, Math.max(baseMinWidth, titleMinWidth));
}

/**
 * Lay out the NGL-style header: the title is always a single centred line in
 * Poppins 600 inside the coloured header band with even padding. Callers widen
 * the card first via storyMinWidth; if the width still cannot fit the preferred
 * title size the title font shrinks until the line fits, never wrapping or
 * clipping. `edge` is the full-width boundary where the coloured header ends
 * and the message background begins; `bottom` is where the message text starts
 * and `height` is the vertical space consumed between the top padding and
 * `bottom`.
 */
export function layoutStoryHeader({ width, measure, titleMeasure = measure }) {
  if (!(width > 0) || !Number.isFinite(width)) {
    throw new RangeError("Invalid story width.");
  }
  const { padding, header: headerSpec } = STORY_GEOMETRY;
  const titleMaxWidth = Math.max(1, width - padding * 2);
  let fontSize = headerSpec.titleFontSize;
  let titleWidth = titleWidthAt(titleMeasure, fontSize);
  while (titleWidth > titleMaxWidth + EPSILON && fontSize > 1) {
    fontSize -= 1;
    titleWidth = titleWidthAt(titleMeasure, fontSize);
  }
  // Absolute safety net for unusual measures: shrink proportionally rather than
  // ever letting the single title line overflow its content box.
  if (titleWidth > titleMaxWidth + EPSILON && titleWidth > 0) {
    fontSize = Math.max(0.01, fontSize * (titleMaxWidth / titleWidth));
    titleWidth = titleWidthAt(titleMeasure, fontSize);
  }
  const lineHeight = Math.max(1, Math.round(fontSize * headerSpec.titleLineHeightRatio));
  const lines = [{ text: STORY_HEADER_TITLE, width: titleWidth }];
  const titleHeight = lineHeight;
  const titleTop = padding;
  // Equal top and bottom padding keeps the title vertically centred in the band.
  const edge = padding + titleHeight + padding;
  const bottom = edge + headerSpec.messageGap;

  return {
    title: {
      text: STORY_HEADER_TITLE,
      lines,
      fontSize,
      lineHeight,
      height: titleHeight,
      top: titleTop,
      left: padding,
      maxWidth: titleMaxWidth,
      align: "center",
    },
    edge,
    height: bottom - padding,
    bottom,
  };
}

/**
 * Lay out a compact, variable-size message box. The canvas has no outer background:
 * its width/height are the box dimensions, and only pixels inside the rounded corners
 * are opaque. Short messages get a narrower box; tall content widens up to maxWidth
 * before the font auto-shrinks so the height never exceeds a 9:16 portrait ratio.
 * Every card has the centred two-colour title header at the top.
 */
export function layoutStoryCard({
  message,
  measure,
  titleMeasure = measure,
  maxWidth: maxWidthOption = STORY_GEOMETRY.maxWidth,
  maxHeight: maxHeightOption = STORY_GEOMETRY.maxHeight,
}) {
  const { padding, radius, message: messageSpec, maxHeightRatio } = STORY_GEOMETRY;
  const maxWidth = Math.max(1, Math.min(maxWidthOption, STORY_GEOMETRY.maxWidth));
  const minWidth = storyMinWidth({ maxWidth, titleMeasure });

  const normalized = normalizeText(message);
  // Measure each hard line without wrapping to find a natural content width.
  const unwrapped = normalized
    ? wrapText(normalized, { maxWidth: 1e9, fontSize: messageSpec.maxFontSize, measure })
    : [];
  const naturalLineWidth = unwrapped.reduce((max, line) => Math.max(max, line.width), 0);
  const hasText = unwrapped.length > 0;

  let width = Math.round(clamp(Math.ceil(naturalLineWidth + padding * 2), minWidth, maxWidth));

  // If a multi-line message would be taller than its narrow box allows, widen the box
  // (up to maxWidth) before shrinking the font. The header is recomputed as the
  // width changes so its centred single-line title stays consistent.
  const maxLineHeight = Math.round(messageSpec.maxFontSize * messageSpec.lineHeightRatio);
  const heightAtMaxFontForWidth = (candidateWidth) => {
    const candidateHeader = layoutStoryHeader({
      width: candidateWidth,
      measure,
      titleMeasure,
    });
    return {
      header: candidateHeader,
      height:
        padding * 2 +
        candidateHeader.height +
        (hasText ? unwrapped.length * maxLineHeight : 0),
    };
  };
  let header = layoutStoryHeader({ width, measure, titleMeasure });
  let heightAtMaxFont = heightAtMaxFontForWidth(width).height;
  for (
    let attempt = 0;
    attempt < 6 && width < maxWidth && heightAtMaxFont > maxBoxHeightForWidth(width, maxHeightOption);
    attempt += 1
  ) {
    const nextWidth = Math.min(maxWidth, Math.max(width + 1, Math.ceil(heightAtMaxFont / maxHeightRatio)));
    if (nextWidth <= width) break;
    width = nextWidth;
    const next = heightAtMaxFontForWidth(width);
    header = next.header;
    heightAtMaxFont = next.height;
  }

  const maxHeight = maxBoxHeightForWidth(width, maxHeightOption);
  const contentWidth = width - padding * 2;
  const textTop = header.bottom;
  const availableTextHeight = Math.max(0, maxHeight - textTop - padding);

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
    header,
    marker: null,
    message: {
      ...fittedMessage,
      top: textTop,
      left: padding,
      maxWidth: contentWidth,
      maxHeight: availableTextHeight,
      align: "center",
    },
    fits: fittedMessage.fits,
  };
}

/** Optional splitting for long messages: toggle threshold and max part size. */
export const STORY_SPLIT = Object.freeze({
  minChars: 280,
  maxPartChars: 260,
});

export function graphemeLength(text) {
  return segmentGraphemes(text).length;
}

export function isLongStoryMessage(message) {
  return graphemeLength(normalizeText(message)) >= STORY_SPLIT.minChars;
}

function packTokens(tokens, maxPartChars, separator) {
  const pieces = [];
  const separatorLength = graphemeLength(separator);
  let current = "";
  let currentLength = 0;

  for (const token of tokens) {
    if (!token) continue;
    const tokenLength = graphemeLength(token);
    if (!current) {
      current = token;
      currentLength = tokenLength;
      continue;
    }
    if (currentLength + separatorLength + tokenLength <= maxPartChars) {
      current += separator + token;
      currentLength += separatorLength + tokenLength;
    } else {
      pieces.push(current);
      current = token;
      currentLength = tokenLength;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

function splitLongWord(word, maxPartChars) {
  const graphemes = segmentGraphemes(word);
  const pieces = [];
  let current = "";
  for (const grapheme of graphemes) {
    if (current && graphemeLength(current) >= maxPartChars) {
      pieces.push(current);
      current = "";
    }
    current += grapheme;
  }
  if (current) pieces.push(current);
  return pieces;
}

function splitLongLine(line, maxPartChars) {
  const words = line.split(/\s+/u).filter(Boolean);
  const tokens = [];
  for (const word of words) {
    if (graphemeLength(word) <= maxPartChars) tokens.push(word);
    else tokens.push(...splitLongWord(word, maxPartChars));
  }
  return packTokens(tokens, maxPartChars, " ");
}

const SENTENCE_END_RE = /^[.!?…।॥]$/u;
const SENTENCE_CLOSE_RE = /^["'”’)\]]$/u;
const WHITESPACE_GRAPHEME_RE = /^\s+$/u;

function splitSentenceUnits(text) {
  const graphemes = segmentGraphemes(text);
  const units = [];
  let start = 0;

  for (let index = 0; index < graphemes.length; index += 1) {
    if (!SENTENCE_END_RE.test(graphemes[index])) continue;
    let after = index + 1;
    while (after < graphemes.length && SENTENCE_CLOSE_RE.test(graphemes[after])) after += 1;
    // Only treat punctuation as a boundary when followed by whitespace or the end.
    if (after < graphemes.length && !WHITESPACE_GRAPHEME_RE.test(graphemes[after])) {
      index = after - 1;
      continue;
    }
    let next = after;
    while (next < graphemes.length && WHITESPACE_GRAPHEME_RE.test(graphemes[next])) next += 1;
    const unit = trimLine(graphemes.slice(start, next).join(""));
    if (unit) units.push(unit);
    start = next;
    index = next - 1;
  }

  if (start < graphemes.length) {
    const unit = trimLine(graphemes.slice(start).join(""));
    if (unit) units.push(unit);
  }
  return units;
}

function splitLongSentence(text, maxPartChars) {
  if (graphemeLength(text) <= maxPartChars) return [text];
  if (text.includes("\n")) {
    const lines = text
      .split("\n")
      .map(trimLine)
      .filter(Boolean);
    if (lines.length > 1) {
      const tokens = [];
      for (const line of lines) {
        if (graphemeLength(line) <= maxPartChars) tokens.push(line);
        else tokens.push(...splitLongLine(line, maxPartChars));
      }
      return packTokens(tokens, maxPartChars, "\n");
    }
  }
  return splitLongLine(text, maxPartChars);
}

function splitOversizedParagraph(text, maxPartChars) {
  const sentences = splitSentenceUnits(text);
  if (sentences.length > 1) {
    const tokens = [];
    for (const sentence of sentences) {
      if (graphemeLength(sentence) <= maxPartChars) tokens.push(sentence);
      else tokens.push(...splitLongSentence(sentence, maxPartChars));
    }
    return packTokens(tokens, maxPartChars, " ");
  }
  return splitLongSentence(text, maxPartChars);
}

/**
 * Split a long message into story-card parts without losing or repeating text.
 * Boundaries are chosen in order: paragraphs, sentences, line breaks, words, and
 * only then grapheme clusters when a single word is too long by itself.
 */
export function splitStoryMessage(message, { maxPartChars = STORY_SPLIT.maxPartChars } = {}) {
  const normalized = normalizeText(message);
  if (!normalized) return [];
  const limit = Math.max(1, Math.floor(maxPartChars));
  const paragraphs = normalized
    .split(/\n[ \t]*\n+/u)
    .map(trimLine)
    .filter(Boolean);

  const blocks = [];
  for (const paragraph of paragraphs) {
    if (graphemeLength(paragraph) <= limit) blocks.push(paragraph);
    else blocks.push(...splitOversizedParagraph(paragraph, limit));
  }

  return packTokens(blocks, limit, "\n\n");
}

/**
 * Lay out split story parts with one shared width and font size. Only part 1
 * carries the centred title header; later parts show just the message and
 * the page marker, with no reserved header space. Multi-part stories get a small
 * page marker at the bottom-left inside the padding.
 */
export function layoutStoryParts(
  parts,
  {
    measure,
    titleMeasure = measure,
    maxWidth: maxWidthOption = STORY_GEOMETRY.maxWidth,
    maxHeight: maxHeightOption = STORY_GEOMETRY.maxHeight,
  },
) {
  const normalizedParts = parts.map(normalizeText);
  if (normalizedParts.length === 0) return [];

  const { padding, radius, message: messageSpec, maxHeightRatio } = STORY_GEOMETRY;
  const maxWidth = Math.max(1, Math.min(maxWidthOption, STORY_GEOMETRY.maxWidth));
  const minWidth = storyMinWidth({ maxWidth, titleMeasure });

  const unwrappedParts = normalizedParts.map((text) =>
    text
      ? wrapText(text, { maxWidth: 1e9, fontSize: messageSpec.maxFontSize, measure })
      : [],
  );
  const naturalLineWidth = unwrappedParts.reduce(
    (maxWidthSoFar, lines) =>
      lines.reduce((lineMax, line) => Math.max(lineMax, line.width), maxWidthSoFar),
    0,
  );

  let width = Math.round(clamp(Math.ceil(naturalLineWidth + padding * 2), minWidth, maxWidth));
  const maxLineHeight = Math.round(messageSpec.maxFontSize * messageSpec.lineHeightRatio);
  const heightAtMaxFontForWidth = (candidateWidth) => {
    const candidateHeader = layoutStoryHeader({
      width: candidateWidth,
      measure,
      titleMeasure,
    });
    const firstLineCount = unwrappedParts[0]?.length ?? 0;
    const laterLineCount = unwrappedParts
      .slice(1)
      .reduce((maxSoFar, lines) => Math.max(maxSoFar, lines.length), 0);
    return {
      header: candidateHeader,
      height: Math.max(
        padding * 2 + candidateHeader.height + firstLineCount * maxLineHeight,
        padding * 2 + laterLineCount * maxLineHeight,
      ),
    };
  };
  let header = layoutStoryHeader({ width, measure, titleMeasure });
  let heightAtMaxFont = heightAtMaxFontForWidth(width).height;
  for (
    let attempt = 0;
    attempt < 6 && width < maxWidth && heightAtMaxFont > maxBoxHeightForWidth(width, maxHeightOption);
    attempt += 1
  ) {
    const nextWidth = Math.min(maxWidth, Math.max(width + 1, Math.ceil(heightAtMaxFont / maxHeightRatio)));
    if (nextWidth <= width) break;
    width = nextWidth;
    const next = heightAtMaxFontForWidth(width);
    header = next.header;
    heightAtMaxFont = next.height;
  }

  const maxHeight = maxBoxHeightForWidth(width, maxHeightOption);
  const contentWidth = width - padding * 2;
  const firstTextTop = header.bottom;
  const firstAvailableHeight = Math.max(0, maxHeight - firstTextTop - padding);
  const laterTextTop = padding;
  const laterAvailableHeight = Math.max(0, maxHeight - laterTextTop - padding);

  // Pick one font size that fits every part, so all cards share typography.
  // Part 1 has less room because of the header; later parts have the full box.
  let chosen = null;
  for (let fontSize = messageSpec.maxFontSize; fontSize >= 10; fontSize -= 1) {
    const lineHeight = Math.round(fontSize * messageSpec.lineHeightRatio);
    const wrappedParts = normalizedParts.map((text) =>
      text ? wrapText(text, { maxWidth: contentWidth, fontSize, measure }) : [],
    );
    const firstHeight = (wrappedParts[0]?.length ?? 0) * lineHeight;
    const laterTallest = wrappedParts
      .slice(1)
      .reduce((maxSoFar, lines) => Math.max(maxSoFar, lines.length), 0);
    chosen = {
      fontSize,
      lineHeight,
      wrappedParts,
      firstHeight,
      laterHeight: laterTallest * lineHeight,
    };
    if (
      chosen.firstHeight <= firstAvailableHeight + EPSILON &&
      chosen.laterHeight <= laterAvailableHeight + EPSILON
    ) {
      break;
    }
  }

  const pageCount = normalizedParts.length;
  return normalizedParts.map((_, index) => {
    const isFirst = index === 0;
    const partHeader = isFirst ? header : null;
    const lines = chosen.wrappedParts[index];
    const messageHeight = lines.length * chosen.lineHeight;
    const textTop = isFirst ? firstTextTop : laterTextTop;
    const availableHeight = isFirst ? firstAvailableHeight : laterAvailableHeight;
    const height = Math.ceil(textTop + messageHeight + padding);
    const fits = messageHeight <= availableHeight + EPSILON;
    return {
      width,
      height,
      padding,
      radius,
      contentWidth,
      maxHeight,
      header: partHeader,
      marker:
        pageCount > 1
          ? {
              text: `${index + 1}/${pageCount}`,
              x: padding,
              y: height - padding / 2,
              fontSize: STORY_GEOMETRY.marker.fontSize,
            }
          : null,
      message: {
        lines,
        fontSize: chosen.fontSize,
        lineHeight: chosen.lineHeight,
        height: messageHeight,
        fits,
        top: textTop,
        left: padding,
        maxWidth: contentWidth,
        maxHeight: availableHeight,
        align: "center",
      },
      fits,
    };
  });
}
