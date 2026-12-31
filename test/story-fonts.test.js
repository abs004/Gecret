import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  STORY_LATIN_SAMPLE,
  STORY_MALAYALAM_SAMPLE,
  STORY_TITLE_SAMPLE,
  hasLatinText,
  hasMalayalamText,
  loadStoryFonts,
} from "../src/lib/storyFonts.js";
import {
  STORY_FONT_STACK,
  STORY_HEADER_TITLE,
  STORY_SYSTEM_FONT_STACK,
  STORY_TITLE_FONT_STACK,
  STORY_TITLE_FONT_WEIGHT,
} from "../src/lib/storyLayout.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeFontSet({
  latin = [{}],
  malayalam = [{}],
  title = [{}],
  failLatin = false,
  failMalayalam = false,
  failTitle = false,
} = {}) {
  const calls = [];
  return {
    calls,
    load(font, text) {
      calls.push({ font, text });
      if (font.includes("Fredoka")) {
        return failLatin ? Promise.reject(new Error("Latin font failed")) : Promise.resolve(latin);
      }
      if (font.includes("Baloo Chettan 2")) {
        return failMalayalam
          ? Promise.reject(new Error("Malayalam font failed"))
          : Promise.resolve(malayalam);
      }
      if (font.includes("Poppins")) {
        return failTitle
          ? Promise.reject(new Error("Title font failed"))
          : Promise.resolve(title);
      }
      return Promise.resolve([]);
    },
  };
}

test("loadStoryFonts awaits Fredoka, Baloo Chettan 2 and Poppins 600 before layout", async () => {
  const fontSet = makeFontSet();
  const result = await loadStoryFonts("Hello ente jeevitham", { fontSet });

  assert.equal(result.loaded, true);
  assert.equal(result.latinLoaded, true);
  assert.equal(result.malayalamLoaded, true);
  assert.equal(result.titleLoaded, true);
  assert.equal(result.fontStack, STORY_FONT_STACK);
  assert.equal(result.titleFontStack, STORY_TITLE_FONT_STACK);
  assert.equal(result.titleFontWeight, STORY_TITLE_FONT_WEIGHT);
  assert.deepEqual(
    fontSet.calls.map((call) => call.font),
    ['400 16px "Fredoka"', '400 16px "Baloo Chettan 2"', '600 16px "Poppins"'],
  );
  // The actual Latin message text is passed to Fredoka; Malayalam and the title
  // face are warmed with representative text so layout never starts mid-load.
  assert.equal(fontSet.calls[0].text, "Hello ente jeevitham");
  assert.equal(fontSet.calls[1].text, STORY_MALAYALAM_SAMPLE);
  assert.equal(fontSet.calls[2].text, STORY_TITLE_SAMPLE);
  assert.equal(STORY_TITLE_SAMPLE, STORY_HEADER_TITLE);
});

test("loadStoryFonts passes actual Malayalam text to Baloo Chettan 2", async () => {
  const message = "Malayalam: മലയാളം അക്ഷരങ്ങൾ — ശ്രീക്കുട്ടൻ";
  const fontSet = makeFontSet();
  const result = await loadStoryFonts(message, { fontSet });

  assert.equal(result.loaded, true);
  assert.equal(fontSet.calls[0].text, message);
  assert.equal(fontSet.calls[1].text, message);

  const malayalamOnly = makeFontSet();
  await loadStoryFonts("മലയാളം", { fontSet: malayalamOnly });
  assert.equal(malayalamOnly.calls[0].text, STORY_LATIN_SAMPLE);
  assert.equal(malayalamOnly.calls[1].text, "മലയാളം");
});

test("loadStoryFonts falls back to system fonts when either face fails or is missing", async () => {
  const missingLatin = makeFontSet({ latin: [] });
  const latinResult = await loadStoryFonts("Hello", { fontSet: missingLatin });
  assert.equal(latinResult.loaded, false);
  assert.equal(latinResult.latinLoaded, false);
  assert.equal(latinResult.fontStack, STORY_SYSTEM_FONT_STACK);

  const missingMalayalam = makeFontSet({ malayalam: [] });
  const malayalamResult = await loadStoryFonts("Hello", { fontSet: missingMalayalam });
  assert.equal(malayalamResult.loaded, false);
  assert.equal(malayalamResult.malayalamLoaded, false);
  assert.equal(malayalamResult.fontStack, STORY_SYSTEM_FONT_STACK);

  const rejected = makeFontSet({ failMalayalam: true });
  const rejectedResult = await loadStoryFonts("Hello", { fontSet: rejected });
  assert.equal(rejectedResult.loaded, false);
  assert.equal(rejectedResult.fontStack, STORY_SYSTEM_FONT_STACK);

  const unavailable = await loadStoryFonts("Hello", { fontSet: null });
  assert.equal(unavailable.loaded, false);
  assert.equal(unavailable.fontStack, STORY_SYSTEM_FONT_STACK);
  assert.equal(unavailable.titleFontWeight, 400);
});

test("title font failure falls back to weight 400 without synthetic bold", async () => {
  for (const options of [{ failTitle: true }, { title: [] }]) {
    const fontSet = makeFontSet(options);
    const result = await loadStoryFonts("Hello", { fontSet });
    assert.equal(result.titleLoaded, false);
    assert.equal(result.loaded, false);
    assert.equal(result.fontStack, STORY_FONT_STACK);
    assert.equal(result.titleFontStack, STORY_FONT_STACK);
    assert.equal(result.titleFontWeight, 400);
  }
});

test("loadStoryFonts times out to system fonts if a font request stalls", async () => {
  const stalled = {
    load() {
      return new Promise(() => {});
    },
  };
  const result = await loadStoryFonts("Hello", { fontSet: stalled, timeoutMs: 10 });
  assert.equal(result.loaded, false);
  assert.equal(result.fontStack, STORY_SYSTEM_FONT_STACK);
});

test("script detection identifies Latin and Malayalam text", () => {
  assert.equal(hasLatinText("ente jeevitham"), true);
  assert.equal(hasLatinText("മലയാളം"), false);
  assert.equal(hasLatinText("123 !?"), false);
  assert.equal(hasMalayalamText("മലയാളം"), true);
  assert.equal(hasMalayalamText("English only"), false);
  assert.equal(hasMalayalamText(""), false);
});

test("self-hosted woff2 fonts and OFL licences exist and CSS stays local", () => {
  const fontsDir = path.join(root, "public", "fonts");
  for (const file of [
    "fredoka-latin-400.woff2",
    "baloo-chettan-2-malayalam-400.woff2",
    "poppins-latin-600.woff2",
    "Fredoka-OFL.txt",
    "BalooChettan2-OFL.txt",
    "Poppins-OFL.txt",
  ]) {
    const fullPath = path.join(fontsDir, file);
    assert.ok(existsSync(fullPath), `${file} exists`);
    assert.ok(readFileSync(fullPath).length > 0, `${file} is not empty`);
  }
  for (const licence of ["Fredoka-OFL.txt", "BalooChettan2-OFL.txt", "Poppins-OFL.txt"]) {
    const text = readFileSync(path.join(fontsDir, licence), "utf8");
    assert.match(text, /SIL Open Font License, Version 1\.1/);
    assert.match(text, /Copyright \d{4}/);
  }
  for (const woff2 of [
    "fredoka-latin-400.woff2",
    "baloo-chettan-2-malayalam-400.woff2",
    "poppins-latin-600.woff2",
  ]) {
    const bytes = readFileSync(path.join(fontsDir, woff2));
    assert.equal(bytes.subarray(0, 4).toString("ascii"), "wOF2");
  }

  const css = readFileSync(path.join(root, "src", "inboxFonts.css"), "utf8");
  assert.match(css, /font-family:\s*"Fredoka"/);
  assert.match(css, /font-family:\s*"Baloo Chettan 2"/);
  assert.match(css, /font-family:\s*"Poppins"/);
  assert.equal((css.match(/font-weight:\s*400/g) || []).length, 2);
  assert.equal((css.match(/font-weight:\s*600/g) || []).length, 1);
  assert.match(css, /url\("\/fonts\/fredoka-latin-400\.woff2"\)/);
  assert.match(css, /url\("\/fonts\/baloo-chettan-2-malayalam-400\.woff2"\)/);
  assert.match(css, /url\("\/fonts\/poppins-latin-600\.woff2"\)/);
  assert.doesNotMatch(css, /fonts\.googleapis\.com|fonts\.gstatic\.com|@import/i);

  const headers = readFileSync(path.join(root, "public", "_headers"), "utf8");
  assert.match(headers, /font-src 'self'/);
  assert.doesNotMatch(headers, /fonts\.googleapis\.com|fonts\.gstatic\.com/);
});
