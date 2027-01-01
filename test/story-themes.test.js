import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_STORY_THEME_ID,
  STORY_THEMES,
  STORY_THEME_STORAGE_KEY,
  getStoryTheme,
  getStoryThemeStorage,
  isStoryThemeId,
  readStoredStoryTheme,
  writeStoredStoryTheme,
} from "../src/lib/storyThemes.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseHexColor(color) {
  const match = /^#([0-9a-f]{6})$/i.exec(color);
  assert.ok(match, `expected 6-digit hex colour, got ${color}`);
  const value = Number.parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function relativeLuminance(color) {
  const channels = parseHexColor(color).map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.03928
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(a, b) {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

test("story themes include dark default plus light, mint, violet, sunset, ocean, rose and gold", () => {
  assert.equal(STORY_THEMES.length, 8);
  assert.equal(DEFAULT_STORY_THEME_ID, "dark");
  assert.deepEqual(
    STORY_THEMES.map((theme) => theme.id),
    ["dark", "light", "mint", "violet", "sunset", "ocean", "rose", "gold"],
  );
  assert.deepEqual(
    STORY_THEMES.map((theme) => theme.label),
    ["Dark", "Light", "Mint", "Violet", "Sunset", "Ocean", "Rose", "Gold"],
  );
  assert.equal(new Set(STORY_THEMES.map((theme) => theme.id)).size, 8);
  assert.equal(new Set(STORY_THEMES.map((theme) => theme.label)).size, 8);

  const dark = getStoryTheme("dark");
  assert.deepEqual(dark.background, ["#111821", "#0a0e14"]);
  assert.equal(getStoryTheme("not-a-theme").id, "dark");
  assert.equal(isStoryThemeId("ocean"), true);
  assert.equal(isStoryThemeId("rose"), true);
  assert.equal(isStoryThemeId("gold"), true);
  assert.equal(isStoryThemeId("neon"), false);

  const rose = getStoryTheme("rose");
  assert.equal(rose.label, "Rose");
  assert.equal(rose.headerText, "#fff2f8");
  assert.equal(rose.text, "#3b1024");
  assert.ok(relativeLuminance(rose.headerBackground[0]) < relativeLuminance(rose.background[0]));
  const gold = getStoryTheme("gold");
  assert.equal(gold.label, "Gold");
  assert.equal(gold.headerText, "#fff9ec");
  assert.equal(gold.text, "#332006");
  assert.ok(relativeLuminance(gold.headerBackground[0]) < relativeLuminance(gold.background[0]));
});

test("every story theme has distinct readable title, message and page-number colours", () => {
  for (const theme of STORY_THEMES) {
    assert.ok(Array.isArray(theme.headerBackground), `${theme.id} header background`);
    assert.ok(theme.headerBackground.length >= 2, `${theme.id} header needs a gradient`);
    assert.ok(theme.background.length >= 2, `${theme.id} message needs a gradient`);
    assert.notDeepEqual(
      theme.headerBackground,
      theme.background,
      `${theme.id} header and message colours must differ`,
    );
    assert.match(theme.border, /^#[0-9a-f]{6}$/i, `${theme.id} border`);
    assert.match(theme.headerText, /^#[0-9a-f]{6}$/i, `${theme.id} header text`);
    assert.match(theme.text, /^#[0-9a-f]{6}$/i, `${theme.id} message text`);
    assert.match(theme.marker, /^#[0-9a-f]{6}$/i, `${theme.id} marker`);
    assert.equal(theme.logoRing, undefined, `${theme.id} has no story-card logo ring`);

    for (const background of theme.headerBackground) {
      const titleRatio = contrastRatio(theme.headerText, background);
      assert.ok(
        titleRatio >= 4.5,
        `${theme.id} title contrast ${titleRatio.toFixed(2)} on ${background}`,
      );
    }
    for (const background of theme.background) {
      const messageRatio = contrastRatio(theme.text, background);
      assert.ok(
        messageRatio >= 4.5,
        `${theme.id} message contrast ${messageRatio.toFixed(2)} on ${background}`,
      );
      const markerRatio = contrastRatio(theme.marker, background);
      assert.ok(
        markerRatio >= 4.5,
        `${theme.id} page-number contrast ${markerRatio.toFixed(2)} on ${background}`,
      );
    }

    // The full-width boundary between header and message must be clearly visible.
    const edgeRatio = contrastRatio(
      theme.headerBackground[theme.headerBackground.length - 1],
      theme.background[0],
    );
    assert.ok(
      edgeRatio >= 1.25,
      `${theme.id} header/message edge contrast ${edgeRatio.toFixed(2)}`,
    );
  }
});

test("story theme swatches are labelled, match every palette and wrap on a 320px screen", () => {
  const css = readFileSync(path.join(root, "src/styles.css"), "utf8");
  const component = readFileSync(
    path.join(root, "src/components/StoryCardExport.jsx"),
    "utf8",
  );

  assert.match(component, /STORY_THEMES\.map\(/);
  assert.match(component, /<span className="story-swatch-label">\{option\.label\}<\/span>/);
  assert.match(css, /\.story-theme-swatches\s*\{[^}]*display:\s*grid;/s);
  assert.match(
    css,
    /\.story-theme-swatches\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\);/s,
  );
  assert.match(
    css,
    /@media \(min-width: 860px\)\s*\{\s*\.story-theme-swatches\s*\{\s*grid-template-columns:\s*repeat\(8,\s*minmax\(0,\s*1fr\)\);/s,
  );

  for (const theme of STORY_THEMES) {
    const rule = new RegExp(`\\.story-swatch-${theme.id}\\s*\\{([^}]*)\\}`, "s");
    const match = rule.exec(css);
    assert.ok(match, `${theme.id} swatch has a colour rule`);
    for (const stop of theme.background) {
      assert.ok(
        match[1].toLowerCase().includes(stop.toLowerCase()),
        `${theme.id} swatch uses its message colour ${stop}`,
      );
    }
  }
  assert.match(
    css,
    /\.story-swatch-input:checked \+ \.story-swatch-light::after,\s*\.story-swatch-input:checked \+ \.story-swatch-rose::after,\s*\.story-swatch-input:checked \+ \.story-swatch-gold::after\s*\{[^}]*border-color:\s*#0b1220;/s,
  );
});

test("all themes flow through single cards, split parts, photos, sharing and downloads", () => {
  const canvas = readFileSync(path.join(root, "src/lib/storyCanvas.js"), "utf8");
  const component = readFileSync(
    path.join(root, "src/components/StoryCardExport.jsx"),
    "utf8",
  );

  assert.match(canvas, /getStoryTheme\(themeId\)/);
  assert.match(canvas, /theme\.headerBackground/);
  assert.match(canvas, /theme\.background/);
  assert.match(canvas, /theme\.headerText/);
  assert.match(canvas, /theme\.text/);
  assert.match(component, /STORY_THEMES\.map\(/);
  assert.match(component, /readStoredStoryTheme\(getStoryThemeStorage\(\)\)/);
  assert.match(component, /writeStoredStoryTheme\(nextThemeId, getStoryThemeStorage\(\)\)/);
  assert.match(
    component,
    /createStoryPhotoLayers\(\{ message, split: splitActive, themeId \}\)/,
  );
  assert.match(component, /createStoryBlobs\(\{ message, split: splitActive, themeId \}\)/);
  assert.match(component, /navigator\.share\(\{ files: targetFiles/);
  assert.match(component, /makeStoryFilename\(/);
});

test("stored theme preference falls back to dark when missing, invalid or unavailable", () => {
  const memory = new Map();
  const storage = {
    getItem(key) {
      return memory.has(key) ? memory.get(key) : null;
    },
    setItem(key, value) {
      memory.set(key, value);
    },
  };

  assert.equal(readStoredStoryTheme(storage), "dark");
  assert.equal(writeStoredStoryTheme("violet", storage), true);
  assert.equal(memory.get(STORY_THEME_STORAGE_KEY), "violet");
  assert.equal(readStoredStoryTheme(storage), "violet");

  assert.equal(writeStoredStoryTheme("rose", storage), true);
  assert.equal(memory.get(STORY_THEME_STORAGE_KEY), "rose");
  assert.equal(readStoredStoryTheme(storage), "rose");
  assert.equal(writeStoredStoryTheme("gold", storage), true);
  assert.equal(memory.get(STORY_THEME_STORAGE_KEY), "gold");
  assert.equal(readStoredStoryTheme(storage), "gold");

  memory.set(STORY_THEME_STORAGE_KEY, "neon");
  assert.equal(readStoredStoryTheme(storage), "dark");
  assert.equal(writeStoredStoryTheme("neon", storage), false);
  assert.equal(memory.get(STORY_THEME_STORAGE_KEY), "neon");

  const blockedStorage = {
    getItem() {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("full");
    },
  };
  assert.equal(readStoredStoryTheme(blockedStorage), "dark");
  assert.equal(writeStoredStoryTheme("mint", blockedStorage), false);
  assert.equal(readStoredStoryTheme(null), "dark");
  assert.equal(writeStoredStoryTheme("mint", null), false);
  assert.equal(getStoryThemeStorage(), null);
});
