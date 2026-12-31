/**
 * Browser font loading for story cards and message text.
 *
 * Fredoka (Latin) and Baloo Chettan 2 (Malayalam) are self-hosted and loaded by
 * the lazy inbox stylesheet. Canvas drawing must explicitly await both faces
 * before measuring, wrapping or splitting text.
 */
import {
  STORY_FONT_STACK,
  STORY_FONT_WEIGHT,
  STORY_LATIN_FONT_FAMILY,
  STORY_MALAYALAM_FONT_FAMILY,
  STORY_SYSTEM_FONT_STACK,
} from "./storyLayout.js";

export const STORY_FONT_LOAD_TIMEOUT_MS = 4000;
export const STORY_LATIN_SAMPLE = "Aa";
export const STORY_MALAYALAM_SAMPLE = "മലയാളം";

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
    fontStack: STORY_SYSTEM_FONT_STACK,
  };
}

/**
 * Wait for both families before canvas measuring. The actual message text is
 * passed when it contains each script, otherwise a small representative sample
 * warms the face so layout never starts while a font is still loading.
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
    const [latinFaces, malayalamFaces] = await Promise.race([
      Promise.all([
        fonts.load(`${STORY_FONT_WEIGHT} 16px "${STORY_LATIN_FONT_FAMILY}"`, latinText),
        fonts.load(`${STORY_FONT_WEIGHT} 16px "${STORY_MALAYALAM_FONT_FAMILY}"`, malayalamText),
      ]),
      timer.promise,
    ]);
    const latinLoaded = Array.isArray(latinFaces) ? latinFaces.length > 0 : Boolean(latinFaces);
    const malayalamLoaded = Array.isArray(malayalamFaces)
      ? malayalamFaces.length > 0
      : Boolean(malayalamFaces);
    const loaded = latinLoaded && malayalamLoaded;
    return {
      loaded,
      latinLoaded,
      malayalamLoaded,
      fontStack: loaded ? STORY_FONT_STACK : STORY_SYSTEM_FONT_STACK,
    };
  } catch {
    return fallbackResult();
  } finally {
    timer.cancel();
  }
}
