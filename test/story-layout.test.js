import test from "node:test";
import assert from "node:assert/strict";
import {
  STORY_GEOMETRY,
  STORY_REPLY_MAX_CHARS,
  formatStoryLink,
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
  maxWidth: 832,
  maxHeight: 912,
  maxFontSize: 60,
  minFontSize: 10,
  lineHeightRatio: 1.32,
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

  const message = `${"Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(30)}`.slice(
    0,
    1000,
  );
  const fitted = layoutFittedText(message, { ...FITTED_OPTIONS, measure });
  assert.equal(fitted.fits, true);
  assert.ok(fitted.height <= FITTED_OPTIONS.maxHeight + 0.01);
  assert.ok(fitted.fontSize < FITTED_OPTIONS.maxFontSize);
  assert.equal(fitted.lines.map((line) => line.text).join(" ").replace(/\s+/g, " ").trim(), message.trim());
});

test("a 1000-character message fits for English, Manglish, Malayalam and emoji", () => {
  const wideMeasure = makeMeasure(1);
  const samples = [
    "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(30).slice(0, 1000),
    "ente jeevithathile ettavum valiya sandosham ninne kandappol thanne anu. ".repeat(30).slice(0, 1000),
    "മലയാളം അക്ഷരങ്ങളും ചിഹ്നങ്ങളും കൂട്ടിച്ചേർത്ത ഒരു നീണ്ട സന്ദേശം. ".repeat(30).slice(0, 1000),
    "😀".repeat(500), // 1000 UTF-16 code units, 500 grapheme clusters
    "W".repeat(1000), // worst-case wide unbroken text
  ];

  for (const sample of samples) {
    const layout = layoutFittedText(sample, { ...FITTED_OPTIONS, measure: wideMeasure });
    assert.equal(layout.fits, true, `fits ${sample.slice(0, 20)}`);
    assert.ok(layout.height <= FITTED_OPTIONS.maxHeight + 0.01);
    assert.equal(nonWhitespace(layout.lines.map((line) => line.text).join("")), nonWhitespace(sample));
  }
});

test("layoutStoryCard fits a 1000-character message with a 280-character reply and stays in the safe area", () => {
  const message = "W".repeat(1000);
  const reply = "R".repeat(STORY_REPLY_MAX_CHARS);
  const story = layoutStoryCard({ message, reply, measure: makeMeasure(1) });

  assert.equal(story.fits, true);
  assert.ok(story.reply);
  assert.ok(story.message.height <= story.message.maxHeight + 0.01);
  assert.ok(
    story.message.top + story.message.height <=
      story.dividerY - STORY_GEOMETRY.reply.dividerGapBelow + 0.01,
  );
  assert.ok(story.reply.height <= story.reply.maxHeight + 0.01);
  assert.ok(story.reply.top + story.reply.height <= story.innerBottom + 0.01);
  assert.ok(story.message.top >= STORY_GEOMETRY.safeTop);
  assert.ok(story.innerBottom <= STORY_GEOMETRY.safeBottom);

  assert.ok(STORY_GEOMETRY.header.logoY >= STORY_GEOMETRY.safeTop);
  assert.ok(STORY_GEOMETRY.footer.y >= STORY_GEOMETRY.safeTop);
  assert.ok(
    STORY_GEOMETRY.footer.y + STORY_GEOMETRY.footer.height <= STORY_GEOMETRY.safeBottom,
  );
  assert.equal(nonWhitespace(story.message.lines.map((line) => line.text).join("")), message);
  assert.equal(nonWhitespace(story.reply.lines.map((line) => line.text).join("")), reply);
});

test("without a reply the message uses the full card height", () => {
  const measure = makeMeasure();
  const story = layoutStoryCard({ message: "Hello", reply: "   ", measure });
  assert.equal(story.reply, null);
  assert.equal(story.dividerY, null);
  assert.equal(story.message.maxHeight, story.innerBottom - story.message.top);
});

test("formatStoryLink shows the owner's send link without a scheme", () => {
  assert.equal(
    formatStoryLink("https://gecret.gecapps.workers.dev/", "alice"),
    "gecret.gecapps.workers.dev/to/alice",
  );
  assert.equal(formatStoryLink("http://localhost:8787", "alice"), "localhost:8787/to/alice");
  assert.equal(formatStoryLink("", "alice"), "/to/alice");
});
