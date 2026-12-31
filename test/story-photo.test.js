import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  STORY_PHOTO_BOX_LAYOUT_MAX_HEIGHT,
  STORY_PHOTO_BOX_LAYOUT_MAX_WIDTH,
  STORY_PHOTO_BOX_SCALE,
  STORY_PHOTO_DIM,
  STORY_PHOTO_ERRORS,
  STORY_PHOTO_HEIGHT,
  STORY_PHOTO_MAX_EDGE,
  STORY_PHOTO_SAFE_BOTTOM,
  STORY_PHOTO_SAFE_HEIGHT,
  STORY_PHOTO_SAFE_TOP,
  STORY_PHOTO_WIDTH,
  STORY_PHOTO_ZOOM,
  StoryPhotoError,
  clampBoxScale,
  clampPhotoDim,
  clampPhotoZoom,
  formatPhotoLoadError,
  getCoverPlacement,
  getDownscaledDimensions,
  getPhotoBoxPlacement,
  isHeicFile,
  loadStoryPhoto,
} from "../src/lib/storyPhoto.js";
import { drawPhotoComposition } from "../src/lib/storyCanvas.js";
import {
  layoutStoryCard,
  layoutStoryParts,
  segmentGraphemes,
  splitStoryMessage,
} from "../src/lib/storyLayout.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeMeasure(unit = 0.6) {
  return (text, fontSize) => segmentGraphemes(text).length * fontSize * unit;
}

test("photo exports are 1080x1920 with 250px top and bottom clear", () => {
  assert.equal(STORY_PHOTO_WIDTH, 1080);
  assert.equal(STORY_PHOTO_HEIGHT, 1920);
  assert.equal(STORY_PHOTO_SAFE_TOP, 250);
  assert.equal(STORY_PHOTO_SAFE_BOTTOM, 250);
  assert.equal(STORY_PHOTO_SAFE_HEIGHT, 1420);
  assert.equal(STORY_PHOTO_MAX_EDGE, 2048);
  assert.ok(STORY_PHOTO_BOX_LAYOUT_MAX_WIDTH <= STORY_PHOTO_WIDTH);
  assert.ok(STORY_PHOTO_BOX_LAYOUT_MAX_HEIGHT <= STORY_PHOTO_SAFE_HEIGHT);
});

test("cover placement crops to fill and clamps drag offsets", () => {
  const square = getCoverPlacement({ photoWidth: 1000, photoHeight: 1000 });
  assert.equal(square.scale, 1.92);
  assert.equal(square.drawWidth, 1920);
  assert.equal(square.drawHeight, 1920);
  assert.equal(square.drawX, -420);
  assert.equal(square.drawY, 0);
  assert.equal(square.maxOffsetX, 420);
  assert.equal(square.maxOffsetY, 0);

  // Left/right pan clamps so the canvas stays fully covered.
  const panned = getCoverPlacement({
    photoWidth: 1000,
    photoHeight: 1000,
    offsetX: 9999,
    offsetY: -9999,
  });
  assert.equal(panned.offsetX, 420);
  assert.equal(panned.offsetY, 0);
  assert.equal(panned.drawX, 0);
  assert.equal(panned.drawY, 0);

  const portrait = getCoverPlacement({ photoWidth: 1000, photoHeight: 3000 });
  assert.equal(portrait.drawWidth, 1080);
  assert.equal(portrait.maxOffsetX, 0);
  assert.ok(portrait.maxOffsetY > 0);
  const portraitPulled = getCoverPlacement({
    photoWidth: 1000,
    photoHeight: 3000,
    offsetY: -99999,
  });
  assert.equal(portraitPulled.offsetY, -portrait.maxOffsetY);
  assert.ok(portraitPulled.drawY <= 0);
  assert.ok(portraitPulled.drawY + portraitPulled.drawHeight >= STORY_PHOTO_HEIGHT);
  assert.ok(portraitPulled.drawX <= 0);
  assert.ok(portraitPulled.drawX + portraitPulled.drawWidth >= STORY_PHOTO_WIDTH);

  // Landscape covers the full height and zooms around the centre.
  const landscape = getCoverPlacement({ photoWidth: 3000, photoHeight: 2000, zoom: 2 });
  assert.equal(landscape.scale, 1.92);
  assert.ok(landscape.drawWidth > STORY_PHOTO_WIDTH);
  assert.ok(landscape.drawHeight >= STORY_PHOTO_HEIGHT);
  const recentered = getCoverPlacement({ photoWidth: 3000, photoHeight: 2000, offsetX: 500, offsetY: 500 });
  assert.ok(recentered.drawX <= 0);
  assert.ok(recentered.drawY <= 0);
  assert.ok(recentered.drawX + recentered.drawWidth >= STORY_PHOTO_WIDTH);
  assert.ok(recentered.drawY + recentered.drawHeight >= STORY_PHOTO_HEIGHT);

  assert.throws(() => getCoverPlacement({ photoWidth: 0, photoHeight: 100 }));
  assert.throws(() => getCoverPlacement({ photoWidth: 100, photoHeight: -1 }));
});

test("message box stays centred and keeps top and bottom 250px clear at every scale", () => {
  const measure = makeMeasure(0.6);
  const samples = [
    "Hi!",
    "A short note for the story.",
    "Lorem ipsum dolor sit amet. ".repeat(20),
    "മലയാളം അക്ഷരങ്ങളും ചിഹ്നങ്ങളും കൂട്ടിച്ചേർത്ത ഒരു നീണ്ട സന്ദേശം. ".repeat(8),
  ];

  for (const sample of samples) {
    const card = layoutStoryCard({
      message: sample,
      measure,
      maxWidth: STORY_PHOTO_BOX_LAYOUT_MAX_WIDTH,
      maxHeight: STORY_PHOTO_BOX_LAYOUT_MAX_HEIGHT,
    });
    assert.equal(card.fits, true);
    assert.ok(card.width <= STORY_PHOTO_BOX_LAYOUT_MAX_WIDTH);
    assert.ok(card.height <= STORY_PHOTO_BOX_LAYOUT_MAX_HEIGHT);

    for (const boxScale of [
      STORY_PHOTO_BOX_SCALE.min,
      1,
      STORY_PHOTO_BOX_SCALE.max,
    ]) {
      const placement = getPhotoBoxPlacement(card.width, card.height, boxScale);
      assert.ok(Math.abs(placement.x * 2 + placement.width - STORY_PHOTO_WIDTH) < 1e-6);
      assert.ok(placement.top >= STORY_PHOTO_SAFE_TOP - 1e-6);
      assert.ok(placement.bottom <= STORY_PHOTO_HEIGHT - STORY_PHOTO_SAFE_BOTTOM + 1e-6);
      assert.ok(
        Math.abs(placement.top + placement.height / 2 - STORY_PHOTO_HEIGHT / 2) < 1e-6,
      );
    }
  }

  // Even an oversized layer is uniformly fitted instead of clipped.
  const oversized = getPhotoBoxPlacement(2000, 4000, STORY_PHOTO_BOX_SCALE.max);
  assert.ok(oversized.width <= STORY_PHOTO_WIDTH + 1e-6);
  assert.ok(oversized.height <= STORY_PHOTO_SAFE_HEIGHT + 1e-6);
  assert.ok(oversized.top >= STORY_PHOTO_SAFE_TOP - 1e-6);
  assert.ok(oversized.bottom <= STORY_PHOTO_HEIGHT - STORY_PHOTO_SAFE_BOTTOM + 1e-6);

  // Split parts use the same custom bounds and stay inside the safe area.
  const parts = splitStoryMessage("Lorem ipsum dolor sit amet. ".repeat(60), {
    maxPartChars: 160,
  });
  const layouts = layoutStoryParts(parts, {
    measure,
    maxWidth: STORY_PHOTO_BOX_LAYOUT_MAX_WIDTH,
    maxHeight: STORY_PHOTO_BOX_LAYOUT_MAX_HEIGHT,
  });
  assert.ok(layouts.length > 1);
  for (const layout of layouts) {
    assert.equal(layout.fits, true);
    assert.ok(layout.width <= STORY_PHOTO_BOX_LAYOUT_MAX_WIDTH);
    assert.ok(layout.height <= STORY_PHOTO_BOX_LAYOUT_MAX_HEIGHT);
    const placement = getPhotoBoxPlacement(
      layout.width,
      layout.height,
      STORY_PHOTO_BOX_SCALE.max,
    );
    assert.ok(placement.top >= STORY_PHOTO_SAFE_TOP - 1e-6);
    assert.ok(placement.bottom <= STORY_PHOTO_HEIGHT - STORY_PHOTO_SAFE_BOTTOM + 1e-6);
  }
});

test("large photo dimensions downscale safely while keeping orientation and aspect ratio", () => {
  assert.deepEqual(getDownscaledDimensions(1080, 1920), {
    width: 1080,
    height: 1920,
    scaled: false,
  });
  assert.deepEqual(getDownscaledDimensions(2048, 2048), {
    width: 2048,
    height: 2048,
    scaled: false,
  });
  assert.deepEqual(getDownscaledDimensions(8000, 6000), {
    width: 2048,
    height: 1536,
    scaled: true,
  });
  assert.deepEqual(getDownscaledDimensions(6000, 8000), {
    width: 1536,
    height: 2048,
    scaled: true,
  });
  assert.deepEqual(getDownscaledDimensions(12000, 100), {
    width: 2048,
    height: 17,
    scaled: true,
  });
  assert.throws(() => getDownscaledDimensions(0, 100));
  assert.throws(() => getDownscaledDimensions(100, 100, 0));
});

test("photo sliders clamp zoom, box scale and dim to safe ranges", () => {
  assert.equal(clampPhotoZoom(0.1), STORY_PHOTO_ZOOM.min);
  assert.equal(clampPhotoZoom(99), STORY_PHOTO_ZOOM.max);
  assert.equal(clampPhotoZoom("2"), 2);
  assert.equal(clampPhotoZoom("nope"), STORY_PHOTO_ZOOM.default);

  assert.equal(clampBoxScale(0.1), STORY_PHOTO_BOX_SCALE.min);
  assert.equal(clampBoxScale(5), STORY_PHOTO_BOX_SCALE.max);
  assert.equal(clampBoxScale(undefined), STORY_PHOTO_BOX_SCALE.default);

  assert.equal(clampPhotoDim(-1), STORY_PHOTO_DIM.min);
  assert.equal(clampPhotoDim(5), STORY_PHOTO_DIM.max);
  assert.equal(clampPhotoDim("0.3"), 0.3);
  assert.equal(clampPhotoDim(NaN), STORY_PHOTO_DIM.default);
});

test("photo loader applies EXIF orientation and downscales huge decoded images", async () => {
  const file = { name: "huge.jpg", type: "image/jpeg", size: 4096 };
  const calls = [];
  const draws = [];
  const closed = [];
  let canvasWidth = 0;
  let canvasHeight = 0;
  const canvas = {
    get width() {
      return canvasWidth;
    },
    set width(value) {
      canvasWidth = value;
    },
    get height() {
      return canvasHeight;
    },
    set height(value) {
      canvasHeight = value;
    },
    getContext(type) {
      assert.equal(type, "2d");
      return {
        imageSmoothingQuality: "low",
        drawImage(...args) {
          draws.push(args);
        },
      };
    },
  };
  const bitmap = {
    width: 8000,
    height: 6000,
    close() {
      closed.push("bitmap");
    },
  };
  const env = {
    async createImageBitmap(input, options) {
      calls.push({ input, options });
      return bitmap;
    },
    createElement(tag) {
      assert.equal(tag, "canvas");
      return canvas;
    },
  };

  const loaded = await loadStoryPhoto(file, env);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, file);
  assert.deepEqual(calls[0].options, { imageOrientation: "from-image" });
  assert.equal(loaded.width, 2048);
  assert.equal(loaded.height, 1536);
  assert.equal(loaded.source, canvas);
  assert.equal(canvas.width, 2048);
  assert.equal(canvas.height, 1536);
  assert.equal(draws.length, 1);
  assert.deepEqual(draws[0], [bitmap, 0, 0, 2048, 1536]);
  assert.deepEqual(closed, ["bitmap"]);

  loaded.dispose();
  assert.equal(canvas.width, 0);
  assert.equal(canvas.height, 0);
});

test("photo loader keeps small images as-is and reuses geometry without a canvas", async () => {
  const file = { name: "small.png", type: "image/png", size: 1000 };
  const closed = [];
  const bitmap = {
    width: 1200,
    height: 1800,
    close() {
      closed.push(true);
    },
  };
  const env = {
    async createImageBitmap(input, options) {
      assert.equal(input, file);
      assert.deepEqual(options, { imageOrientation: "from-image" });
      return bitmap;
    },
    createElement() {
      throw new Error("should not create a canvas for small photos");
    },
  };

  const loaded = await loadStoryPhoto(file, env);
  assert.equal(loaded.source, bitmap);
  assert.equal(loaded.width, 1200);
  assert.equal(loaded.height, 1800);
  loaded.dispose();
  assert.equal(closed.length, 1);
});

test("photo loader reports HEIC, generic unreadable and oversized files clearly", async () => {
  const tooLarge = { name: "big.jpg", type: "image/jpeg", size: 60 * 1024 * 1024 };
  await assert.rejects(
    () => loadStoryPhoto(tooLarge, { createImageBitmap: async () => assert.fail("no decode") }),
    (error) => {
      assert.ok(error instanceof StoryPhotoError);
      assert.equal(error.code, "tooLarge");
      assert.equal(error.message, STORY_PHOTO_ERRORS.tooLarge);
      return true;
    },
  );

  let revoked = 0;
  class FailingImage {
    set src(value) {
      assert.match(value, /^blob:/);
      queueMicrotask(() => this.onerror?.(new Error("decode failed")));
    }
  }
  const failureEnv = {
    async createImageBitmap() {
      throw new Error("unsupported format");
    },
    Image: FailingImage,
    URL: {
      createObjectURL: () => "blob:local-photo",
      revokeObjectURL: () => {
        revoked += 1;
      },
    },
  };

  const heic = { name: "IMG_0001.HEIC", type: "image/heic", size: 2000 };
  await assert.rejects(
    () => loadStoryPhoto(heic, failureEnv),
    (error) => {
      assert.equal(error.code, "heic");
      assert.match(error.message, /HEIC/);
      return true;
    },
  );
  assert.equal(revoked, 1);

  const broken = { name: "broken.jpg", type: "image/jpeg", size: 2000 };
  await assert.rejects(
    () => loadStoryPhoto(broken, failureEnv),
    (error) => {
      assert.equal(error.code, "unreadable");
      assert.match(error.message, /JPEG, PNG or WebP/);
      return true;
    },
  );
  assert.equal(revoked, 2);

  assert.equal(isHeicFile(heic), true);
  assert.equal(isHeicFile({ name: "photo.heif", type: "" }), true);
  assert.equal(isHeicFile({ name: "photo.jpg", type: "image/heif" }), true);
  assert.equal(isHeicFile(broken), false);
  assert.equal(
    formatPhotoLoadError(new StoryPhotoError("heic"), broken),
    STORY_PHOTO_ERRORS.heic,
  );
  assert.equal(formatPhotoLoadError(new Error("x"), heic), STORY_PHOTO_ERRORS.heic);
  assert.equal(formatPhotoLoadError(new Error("x"), broken), STORY_PHOTO_ERRORS.unreadable);
});

test("drawPhotoComposition paints photo, dim overlay and centred message box", () => {
  const calls = [];
  const ctx = {
    fillStyle: "",
    imageSmoothingEnabled: false,
    imageSmoothingQuality: "low",
    save() {
      calls.push(["save"]);
    },
    restore() {
      calls.push(["restore"]);
    },
    scale(x, y) {
      calls.push(["scale", x, y]);
    },
    fillRect(x, y, width, height) {
      calls.push(["fillRect", x, y, width, height, this.fillStyle]);
    },
    drawImage(...args) {
      calls.push(["drawImage", ...args]);
    },
  };
  const layer = { canvas: { layer: true }, width: 480, height: 300 };
  const photo = { source: { photo: true }, width: 1000, height: 1000 };

  drawPhotoComposition(ctx, {
    layer,
    photo,
    transform: { zoom: 1, offsetX: 0, offsetY: 0 },
    boxScale: 1,
    dim: 0.25,
    scale: 0.5,
  });

  assert.deepEqual(calls[0], ["save"]);
  assert.deepEqual(calls[1], ["scale", 0.5, 0.5]);
  assert.equal(calls[2][0], "fillRect");
  assert.deepEqual(calls[2].slice(1, 5), [0, 0, 1080, 1920]);
  assert.equal(calls[2][5], "#000000");
  assert.deepEqual(calls[3], ["drawImage", photo.source, -420, 0, 1920, 1920]);
  assert.deepEqual(calls[4], ["fillRect", 0, 0, 1080, 1920, "rgba(0, 0, 0, 0.25)"]);
  // 480x300 box centred on 1080x1920 at 100%.
  assert.deepEqual(calls[5], ["drawImage", layer.canvas, 300, 810, 480, 300]);
  assert.deepEqual(calls[6], ["restore"]);
  assert.equal(ctx.imageSmoothingEnabled, true);
  assert.equal(ctx.imageSmoothingQuality, "high");
});

test("story photo UI stays local, exposes controls and disables actions until ready", () => {
  const component = readFileSync(path.join(root, "src/components/StoryCardExport.jsx"), "utf8");
  const photoLib = readFileSync(path.join(root, "src/lib/storyPhoto.js"), "utf8");
  const canvasLib = readFileSync(path.join(root, "src/lib/storyCanvas.js"), "utf8");
  const css = readFileSync(path.join(root, "src/styles.css"), "utf8");
  const headers = readFileSync(path.join(root, "public/_headers"), "utf8");

  assert.match(component, /Add background photo/);
  assert.match(component, /Remove photo/);
  assert.match(component, /accept="image\/\*"/);
  assert.match(component, /type="file"/);
  assert.match(component, /loadStoryPhoto\(/);
  assert.match(component, /formatPhotoLoadError\(/);
  assert.match(component, /createStoryPhotoLayers\(/);
  assert.match(component, /createStoryPhotoBlobs\(/);
  assert.match(component, /drawPhotoComposition\(/);
  assert.match(component, /getCoverPlacement\(/);
  assert.match(component, /onPointerDown=/);
  assert.match(component, /onPointerMove=/);
  assert.match(component, /Photo zoom/);
  assert.match(component, /Message box size/);
  assert.match(component, /Photo dim/);
  assert.match(component, /never uploaded or\s+stored/);
  assert.match(component, /photoBusy/);
  assert.ok(
    (component.match(/disabled=\{!previewReady/g) || []).length >= 6,
    "share/download controls stay disabled until images are ready",
  );
  assert.match(component, /1080 × 1920/);

  assert.match(photoLib, /imageOrientation: "from-image"/);
  assert.match(photoLib, /getDownscaledDimensions/);
  assert.match(photoLib, /STORY_PHOTO_WIDTH/);
  assert.match(photoLib, /STORY_PHOTO_HEIGHT/);
  assert.match(photoLib, /STORY_PHOTO_SAFE_TOP/);
  assert.match(photoLib, /STORY_PHOTO_MAX_EDGE = 2048/);
  assert.match(canvasLib, /createStoryPhotoBlobs/);
  assert.match(canvasLib, /createStoryPhotoLayers/);
  assert.match(canvasLib, /drawPhotoComposition/);
  assert.match(canvasLib, /rgba\(0, 0, 0,/);
  assert.match(css, /\.story-photo-stage/);
  assert.match(css, /touch-action:\s*none/);

  // Photo bytes must never leave the browser or be persisted.
  for (const [name, source] of [
    ["storyPhoto.js", photoLib],
    ["StoryCardExport.jsx", component],
  ]) {
    assert.doesNotMatch(
      source,
      /\bfetch\s*\(|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|indexedDB/,
      `${name} never uploads or stores photos`,
    );
    assert.doesNotMatch(source, /console\./, `${name} never logs photo data`);
  }

  // CSP stays strict; blob: is only for local preview images as before.
  assert.match(headers, /img-src 'self' data: blob:;/);
  assert.match(headers, /connect-src 'self' https:\/\/challenges\.cloudflare\.com;/);
  assert.match(headers, /style-src 'self';/);
  assert.doesNotMatch(headers, /unsafe-inline|unsafe-eval|img-src[^;]*\*/);
});
