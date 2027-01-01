/**
 * Story card colour themes and device-local preference storage.
 *
 * Kept free of DOM/canvas code so palette contrast and storage fallbacks can be
 * unit tested in Node. Canvas rendering reads the same colour values.
 */
export const DEFAULT_STORY_THEME_ID = "dark";
export const STORY_THEME_STORAGE_KEY = "gecret.storyTheme";

export const STORY_THEMES = Object.freeze([
  Object.freeze({
    id: "dark",
    label: "Dark",
    headerBackground: Object.freeze(["#2b3f5c", "#203149"]),
    background: Object.freeze(["#111821", "#0a0e14"]),
    border: "#263243",
    text: "#e6edf5",
    headerText: "#e6edf5",
    marker: "#9fb0c3",
  }),
  Object.freeze({
    id: "light",
    label: "Light",
    headerBackground: Object.freeze(["#dbe5f2", "#c7d6e8"]),
    background: Object.freeze(["#ffffff", "#eef2f7"]),
    border: "#c5d0de",
    text: "#0b1220",
    headerText: "#0b1220",
    marker: "#3f4c5f",
  }),
  Object.freeze({
    id: "mint",
    label: "Mint",
    headerBackground: Object.freeze(["#1a7f68", "#0f5f4f"]),
    background: Object.freeze(["#062f2a", "#0d5748", "#167a63"]),
    border: "#2a8f76",
    text: "#f0fff9",
    headerText: "#f0fff9",
    marker: "#d4fbe9",
  }),
  Object.freeze({
    id: "violet",
    label: "Violet",
    headerBackground: Object.freeze(["#5b2f91", "#42206f"]),
    background: Object.freeze(["#26133f", "#3c2065", "#55308a"]),
    border: "#7a55b0",
    text: "#f7f0ff",
    headerText: "#f7f0ff",
    marker: "#e0ccff",
  }),
  Object.freeze({
    id: "sunset",
    label: "Sunset",
    headerBackground: Object.freeze(["#a43f21", "#7e281c"]),
    background: Object.freeze(["#3d0f1b", "#6d2022", "#973a1c"]),
    border: "#c25a2f",
    text: "#fff5e9",
    headerText: "#fff5e9",
    marker: "#ffd7b8",
  }),
  Object.freeze({
    id: "ocean",
    label: "Ocean",
    headerBackground: Object.freeze(["#14789a", "#0b5675"]),
    background: Object.freeze(["#041e33", "#083a55", "#0c5573"]),
    border: "#1e7b9e",
    text: "#ecf8ff",
    headerText: "#ecf8ff",
    marker: "#b5e6ff",
  }),
  Object.freeze({
    id: "rose",
    label: "Rose",
    headerBackground: Object.freeze(["#b31860", "#7b0f42"]),
    background: Object.freeze(["#ffe8f1", "#f8cbdc"]),
    border: "#c4588a",
    text: "#3b1024",
    headerText: "#fff2f8",
    marker: "#7a1a48",
  }),
  Object.freeze({
    id: "gold",
    label: "Gold",
    headerBackground: Object.freeze(["#b45309", "#8a3a06"]),
    background: Object.freeze(["#fff7e3", "#f5e3bd"]),
    border: "#c7862b",
    text: "#332006",
    headerText: "#fff9ec",
    marker: "#70400a",
  }),
]);

export function isStoryThemeId(value) {
  return STORY_THEMES.some((theme) => theme.id === value);
}

export function getStoryTheme(themeId) {
  return STORY_THEMES.find((theme) => theme.id === themeId) ?? STORY_THEMES[0];
}

export function getStoryThemeStorage() {
  try {
    return typeof globalThis.localStorage === "undefined" ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

export function readStoredStoryTheme(storage) {
  try {
    const stored = storage?.getItem?.(STORY_THEME_STORAGE_KEY);
    return isStoryThemeId(stored) ? stored : DEFAULT_STORY_THEME_ID;
  } catch {
    return DEFAULT_STORY_THEME_ID;
  }
}

export function writeStoredStoryTheme(themeId, storage) {
  if (!isStoryThemeId(themeId)) return false;
  try {
    if (!storage?.setItem) return false;
    storage.setItem(STORY_THEME_STORAGE_KEY, themeId);
    return true;
  } catch {
    return false;
  }
}
