import test from "node:test";
import assert from "node:assert/strict";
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

function compositeRgbaOverHex(rgba, backgroundHex) {
  const match = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(rgba);
  assert.ok(match, `expected rgba colour, got ${rgba}`);
  const [r, g, b, alpha] = match.slice(1).map(Number);
  const [br, bg, bb] = parseHexColor(backgroundHex);
  const channels = [r * alpha + br * (1 - alpha), g * alpha + bg * (1 - alpha), b * alpha + bb * (1 - alpha)];
  return `#${channels
    .map((channel) => Math.round(channel).toString(16).padStart(2, "0"))
    .join("")}`;
}

test("story themes include dark default plus light, mint, violet, sunset and ocean", () => {
  assert.equal(STORY_THEMES.length, 6);
  assert.equal(DEFAULT_STORY_THEME_ID, "dark");
  assert.deepEqual(
    STORY_THEMES.map((theme) => theme.id),
    ["dark", "light", "mint", "violet", "sunset", "ocean"],
  );
  assert.deepEqual(
    STORY_THEMES.map((theme) => theme.label),
    ["Dark", "Light", "Mint", "Violet", "Sunset", "Ocean"],
  );
  assert.equal(new Set(STORY_THEMES.map((theme) => theme.id)).size, 6);
  assert.equal(new Set(STORY_THEMES.map((theme) => theme.label)).size, 6);

  const dark = getStoryTheme("dark");
  assert.deepEqual(dark.background, ["#111821", "#0a0e14"]);
  assert.equal(getStoryTheme("not-a-theme").id, "dark");
  assert.equal(isStoryThemeId("ocean"), true);
  assert.equal(isStoryThemeId("neon"), false);
});

test("every story theme has a distinct readable header/message colour pair", () => {
  for (const theme of STORY_THEMES) {
    assert.ok(Array.isArray(theme.headerBackground), `${theme.id} header background`);
    assert.ok(theme.headerBackground.length >= 2, `${theme.id} header needs a gradient`);
    assert.ok(theme.background.length >= 2, `${theme.id} message needs a gradient`);
    assert.notDeepEqual(
      theme.headerBackground,
      theme.background,
      `${theme.id} header and message colours must differ`,
    );
    assert.ok(theme.border.startsWith("#"), `${theme.id} border`);
    assert.match(theme.logoRing, /^rgba\(/, `${theme.id} logo ring`);
    assert.doesNotMatch(theme.logoRing, /,\s*0\s*\)$/, `${theme.id} logo ring must be visible`);

    const allStops = [...theme.headerBackground, ...theme.background];
    for (const background of allStops) {
      const textRatio = contrastRatio(theme.text, background);
      assert.ok(
        textRatio >= 4.5,
        `${theme.id} text contrast ${textRatio.toFixed(2)} on ${background}`,
      );
      const ringComposite = compositeRgbaOverHex(theme.logoRing, background);
      const logoRatio = contrastRatio(ringComposite, background);
      assert.ok(
        logoRatio >= 3,
        `${theme.id} logo ring contrast ${logoRatio.toFixed(2)} on ${background}`,
      );
    }
    for (const background of theme.background) {
      const markerRatio = contrastRatio(theme.marker, background);
      assert.ok(
        markerRatio >= 4.5,
        `${theme.id} marker contrast ${markerRatio.toFixed(2)} on ${background}`,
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
