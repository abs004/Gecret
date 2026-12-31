import test from "node:test";
import assert from "node:assert/strict";
import {
  STORY_GEOMETRY,
  layoutFittedText,
  layoutStoryCard,
  segmentGraphemes,
  wrapText,
} from "../src/lib/storyLayout.js";

function makeMeasure(unit = 0.6) {
  return (text, fontSize) => segmentGraphemes(text).length * fontSize * unit;
}

function nonWhitespace(text) {
  return segmentGraphemes(text)
    .filter((grapheme) => !/^\s+$/u.test(grapheme))
    .join("");
}

const FITTED_OPTIONS = {
  maxWidth: STORY_GEOMETRY.maxWidth - STORY_GEOMETRY.padding * 2,
  maxHeight:
    STORY_GEOMETRY.maxHeight -
    STORY_GEOMETRY.padding * 2 -
    STORY_GEOMETRY.logo.size -
    STORY_GEOMETRY.logo.gap,
  maxFontSize: STORY_GEOMETRY.message.maxFontSize,
  minFontSize: STORY_GEOMETRY.message.minFontSize,
  lineHeightRatio: STORY_GEOMETRY.message.lineHeightRatio,
};

const LONG_SAMPLES = {
  english: "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(30).slice(0, 1000),
  manglish:
    "ente jeevithathile ettavum valiya sandosham ninne kandappol thanne anu. ".repeat(30).slice(0, 1000),
  malayalam:
    "മലയാളം അക്ഷരങ്ങളും ചിഹ്നങ്ങളും കൂട്ടിച്ചേർത്ത ഒരു നീണ്ട സന്ദേശം. ".repeat(30).slice(0, 1000),
  emoji: "😀".repeat(500), // 1000 UTF-16 code units, 500 grapheme clusters
  unbroken: "W".repeat(1000), // worst-case wide unbroken text
};

test("segmentGraphemes keeps emoji sequences, flags and Indic clusters together", () => {
  const clusters = segmentGraphemes("👨‍👩‍👧‍👦🇮🇳👍🏽");
  assert.deepEqual(clusters, ["👨‍👩‍👧‍👦", "🇮🇳", "👍🏽"]);
  assert.deepEqual(segmentGraphemes("നി"), ["നി"]);
  assert.deepEqual(segmentGraphemes(""), []);
});

test("wrapText preserves hard line breaks and blank lines", () => {
  const lines = wrapText("first line\r\n\r\nsecond line", {
    maxWidth: 1000,
    fontSize: 20,
    measure: makeMeasure(),
  });
  assert.deepEqual(
    lines.map((line) => line.text),
    ["first line", "", "second line"],
  );
});

test("wrapText wraps words and breaks very long words without splitting graphemes", () => {
  const measure = makeMeasure();
  const wrapped = wrapText("alpha beta gamma", { maxWidth: 60, fontSize: 10, measure });
  assert.deepEqual(
    wrapped.map((line) => line.text),
    ["alpha beta", "gamma"],
  );
  assert.ok(wrapped.every((line) => line.width <= 60 + 0.01));

  const cluster = "👨‍👩‍👧‍👦🇮🇳നി";
  const longWord = cluster.repeat(12);
  const originalClusters = segmentGraphemes(longWord);
  const split = wrapText(longWord, {
    maxWidth: 80,
    fontSize: 20,
    measure: makeMeasure(1),
  });
  assert.ok(split.length > 1);
  assert.equal(nonWhitespace(split.map((line) => line.text).join("")), nonWhitespace(longWord));

  let cursor = 0;
  for (const line of split) {
    for (const grapheme of segmentGraphemes(line.text)) {
      assert.equal(grapheme, originalClusters[cursor]);
      cursor += 1;
    }
  }
  assert.equal(cursor, originalClusters.length);
});

test("layoutFittedText picks the largest fitting size and keeps all text", () => {
  const measure = makeMeasure();
  const short = layoutFittedText("Hello", { ...FITTED_OPTIONS, measure });
  assert.equal(short.fontSize, FITTED_OPTIONS.maxFontSize);
  assert.equal(short.fits, true);

  const message = LONG_SAMPLES.english;
  const fitted = layoutFittedText(message, { ...FITTED_OPTIONS, measure });
  assert.equal(fitted.fits, true);
  assert.ok(fitted.height <= FITTED_OPTIONS.maxHeight + 0.01);
  assert.ok(fitted.fontSize < FITTED_OPTIONS.maxFontSize);
  assert.equal(
    fitted.lines.map((line) => line.text).join(" ").replace(/\s+/g, " ").trim(),
    message.trim(),
  );
});

test("short messages use a compact narrower box with the logo at the top right", () => {
  const story = layoutStoryCard({ message: "Hi!", measure: makeMeasure() });

  assert.equal(story.width, STORY_GEOMETRY.minWidth);
  assert.equal(story.message.fontSize, STORY_GEOMETRY.message.maxFontSize);
  assert.equal(story.message.lines.length, 1);
  assert.equal(
    story.height,
    STORY_GEOMETRY.padding * 2 +
      STORY_GEOMETRY.logo.size +
      STORY_GEOMETRY.logo.gap +
      story.message.lineHeight,
  );
  assert.ok(story.height < 400);

  assert.equal(story.logo.size, STORY_GEOMETRY.logo.size);
  assert.equal(story.logo.x, story.width - STORY_GEOMETRY.padding - STORY_GEOMETRY.logo.size);
  assert.equal(story.logo.y, STORY_GEOMETRY.padding);
  assert.ok(story.logo.x >= STORY_GEOMETRY.padding);

  // The logo row sits above the message, so the text never overlaps the logo.
  assert.ok(story.message.top >= story.logo.y + story.logo.size + STORY_GEOMETRY.logo.gap);
  assert.equal(story.message.left, STORY_GEOMETRY.padding);
  assert.equal(story.message.maxWidth, story.width - STORY_GEOMETRY.padding * 2);
  assert.equal(story.message.top + story.message.height + STORY_GEOMETRY.padding, story.height);
});

test("longer messages widen the box while height follows the text", () => {
  const measure = makeMeasure(0.6);
  const medium = layoutStoryCard({ message: "Hello there!", measure });
  assert.equal(medium.message.lines.length, 1);
  assert.ok(medium.width > STORY_GEOMETRY.minWidth);
  assert.ok(medium.width < STORY_GEOMETRY.maxWidth);

  const wide = layoutStoryCard({
    message:
      "This is a much longer message that needs to wrap across multiple lines inside the widest box.",
    measure,
  });
  assert.equal(wide.width, STORY_GEOMETRY.maxWidth);
  assert.ok(wide.message.lines.length > 1);
  assert.equal(wide.message.top + wide.message.height + STORY_GEOMETRY.padding, wide.height);
  assert.ok(wide.height <= Math.floor(wide.width * STORY_GEOMETRY.maxHeightRatio));
});

test("multi-line short lines widen the box instead of exceeding 9:16", () => {
  const message = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n");
  const story = layoutStoryCard({ message, measure: makeMeasure(0.6) });

  assert.ok(story.width > STORY_GEOMETRY.minWidth);
  assert.ok(story.width <= STORY_GEOMETRY.maxWidth);
  assert.equal(story.message.fontSize, STORY_GEOMETRY.message.maxFontSize);
  assert.ok(story.height <= Math.floor(story.width * STORY_GEOMETRY.maxHeightRatio));
  assert.equal(story.message.lines.length, 20);
});

test("a 1000-character message fits inside a 9:16 box for every script and emoji", () => {
  const wideMeasure = makeMeasure(1);
  for (const [name, sample] of Object.entries(LONG_SAMPLES)) {
    const story = layoutStoryCard({ message: sample, measure: wideMeasure });
    assert.equal(story.fits, true, `fits ${name}`);
    assert.equal(story.width, STORY_GEOMETRY.maxWidth, `width ${name}`);
    assert.ok(
      story.height <= Math.floor(story.width * STORY_GEOMETRY.maxHeightRatio),
      `height limit ${name}`,
    );
    assert.ok(story.height <= STORY_GEOMETRY.maxHeight, `max height ${name}`);
    assert.ok(story.message.fontSize >= STORY_GEOMETRY.message.minFontSize, `readable ${name}`);
    assert.ok(story.message.height <= story.message.maxHeight + 0.01, `text height ${name}`);
    assert.ok(story.message.top >= story.logo.y + story.logo.size + STORY_GEOMETRY.logo.gap);
    assert.equal(
      story.message.top + story.message.height + STORY_GEOMETRY.padding,
      story.height,
      `even padding ${name}`,
    );
    assert.equal(
      nonWhitespace(story.message.lines.map((line) => line.text).join("")),
      nonWhitespace(sample),
      `no truncation ${name}`,
    );
  }
});

test("1000-character prose stays readable with normal-width text", () => {
  const measure = makeMeasure(0.62);
  for (const [name, sample] of Object.entries(LONG_SAMPLES)) {
    const story = layoutStoryCard({ message: sample, measure });
    assert.equal(story.fits, true, `fits ${name}`);
    assert.ok(story.message.fontSize >= 40, `${name} font size ${story.message.fontSize}`);
    assert.ok(story.height <= Math.floor(story.width * STORY_GEOMETRY.maxHeightRatio));
    assert.equal(
      nonWhitespace(story.message.lines.map((line) => line.text).join("")),
      nonWhitespace(sample),
    );
  }
});
