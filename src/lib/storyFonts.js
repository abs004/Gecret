/**
 * Browser font loading for story cards and message text.
 *
 * Fredoka (Latin), Baloo Chettan 2 (Malayalam) and Poppins 600 (header title)
 * are self-hosted and loaded by the lazy inbox stylesheet. Canvas drawing must
 * explicitly await all faces before measuring, wrapping, splitting or drawing.
 */
import {
  STORY_FONT_STACK,
  STORY_FONT_WEIGHT,
  STORY_HEADER_TITLE,
  STORY_LATIN_FONT_FAMILY,
  STORY_MALAYALAM_FONT_FAMILY,
  STORY_SYSTEM_FONT_STACK,
  STORY_TITLE_FONT_FAMILY,
  STORY_TITLE_FONT_STACK,
  STORY_TITLE_FONT_WEIGHT,
} from "./storyLayout.js";

export const STORY_FONT_LOAD_TIMEOUT_MS = 4000;
export const STORY_LATIN_SAMPLE = "Aa";
export const STORY_MALAYALAM_SAMPLE = "മലയാളം";
export const STORY_TITLE_SAMPLE = STORY_HEADER_TITLE;

const LATIN_TEXT_RE = /[A-Za-z\u00C0-\u024F]/u;
const MALAYALAM_TEXT_RE = /[\u0D00-\u0D7F]/u;

export function hasLatinText(text) {
  return typeof text === "string" && LATIN_TEXT_RE.test(text);
}

export function hasMalayalamText(text) {
  return typeof text === "string" && MALAYALAM_TEXT_RE.test(text);
}

function timeoutAfter(ms) {
  let timer;
  const promise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("Font loading timed out")), ms);
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

function fallbackResult() {
  return {
    loaded: false,
    latinLoaded: false,
    malayalamLoaded: false,
    titleLoaded: false,
    fontStack: STORY_SYSTEM_FONT_STACK,
    titleFontStack: STORY_SYSTEM_FONT_STACK,
    titleFontWeight: STORY_FONT_WEIGHT,
  };
}

function faceLoaded(outcome) {
  if (!outcome || outcome.status !== "fulfilled") return false;
  const faces = outcome.value;
  return Array.isArray(faces) ? faces.length > 0 : Boolean(faces);
}

/**
 * Wait for the message fonts and the Poppins 600 title face before canvas
 * measuring. The actual message text is passed when it contains each script,
 * otherwise a small representative sample warms the face so layout never
 * starts while a font is still loading.
 */
export async function loadStoryFonts(
  message,
  { fontSet, timeoutMs = STORY_FONT_LOAD_TIMEOUT_MS } = {},
) {
  const fonts = fontSet === undefined ? globalThis.document?.fonts : fontSet;
  if (!fonts || typeof fonts.load !== "function") return fallbackResult();

  const text = typeof message === "string" ? message : "";
  const latinText = hasLatinText(text) ? text : STORY_LATIN_SAMPLE;
  const malayalamText = hasMalayalamText(text) ? text : STORY_MALAYALAM_SAMPLE;
  const timer = timeoutAfter(Math.max(0, timeoutMs));

  try {
    const [latinOutcome, malayalamOutcome, titleOutcome] = await Promise.race([
      Promise.allSettled([
        fonts.load(`${STORY_FONT_WEIGHT} 16px "${STORY_LATIN_FONT_FAMILY}"`, latinText),
        fonts.load(`${STORY_FONT_WEIGHT} 16px "${STORY_MALAYALAM_FONT_FAMILY}"`, malayalamText),
        fonts.load(
          `${STORY_TITLE_FONT_WEIGHT} 16px "${STORY_TITLE_FONT_FAMILY}"`,
          STORY_TITLE_SAMPLE,
        ),
      ]),
      timer.promise,
    ]);
    const latinLoaded = faceLoaded(latinOutcome);
    const malayalamLoaded = faceLoaded(malayalamOutcome);
    const titleLoaded = faceLoaded(titleOutcome);
    const messageLoaded = latinLoaded && malayalamLoaded;
    return {
      loaded: messageLoaded && titleLoaded,
      latinLoaded,
      malayalamLoaded,
      titleLoaded,
      fontStack: messageLoaded ? STORY_FONT_STACK : STORY_SYSTEM_FONT_STACK,
      // If Poppins fails to load, fall back at weight 400 so the browser never
      // synthesizes a fake bold face.
      titleFontStack: titleLoaded
        ? STORY_TITLE_FONT_STACK
        : messageLoaded
          ? STORY_FONT_STACK
          : STORY_SYSTEM_FONT_STACK,
      titleFontWeight: titleLoaded ? STORY_TITLE_FONT_WEIGHT : STORY_FONT_WEIGHT,
    };
  } catch {
    return fallbackResult();
  } finally {
    timer.cancel();
  }
}
