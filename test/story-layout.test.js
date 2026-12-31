import test from "node:test";
import assert from "node:assert/strict";
import {
  STORY_FONT_STACK,
  STORY_FONT_WEIGHT,
  STORY_GEOMETRY,
  STORY_LATIN_FONT_FAMILY,
  STORY_MALAYALAM_FONT_FAMILY,
  STORY_SPLIT,
  STORY_SYSTEM_FONT_STACK,
  graphemeLength,
  isLongStoryMessage,
  layoutFittedText,
  layoutStoryCard,
  layoutStoryParts,
  segmentGraphemes,
  splitStoryMessage,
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

test("story typography uses Fredoka 400 with Baloo Chettan 2 Malayalam fallback", () => {
  assert.equal(STORY_LATIN_FONT_FAMILY, "Fredoka");
  assert.equal(STORY_MALAYALAM_FONT_FAMILY, "Baloo Chettan 2");
  assert.equal(STORY_FONT_WEIGHT, 400);
  assert.equal(
    STORY_FONT_STACK,
    `"Fredoka", "Baloo Chettan 2", ${STORY_SYSTEM_FONT_STACK}`,
  );
  assert.ok(STORY_FONT_STACK.startsWith('"Fredoka", "Baloo Chettan 2"'));
  assert.ok(STORY_FONT_STACK.includes("Noto Sans Malayalam"));
  assert.ok(STORY_FONT_STACK.includes("Emoji"));
  assert.equal(STORY_GEOMETRY.message.lineHeightRatio, 1.5);
});

test("segmentGraphemes keeps emoji sequences, flags and Malayalam conjuncts together", () => {
  const clusters = segmentGraphemes("👨‍👩‍👧‍👦🇮🇳👍🏽");
  assert.deepEqual(clusters, ["👨‍👩‍👧‍👦", "🇮🇳", "👍🏽"]);
  assert.deepEqual(segmentGraphemes("നി"), ["നി"]);
  assert.deepEqual(segmentGraphemes("ന്റക്ക"), ["ന്റ", "ക്ക"]);
  assert.deepEqual(segmentGraphemes("ശ്രീക്കുട്ടൻ"), ["ശ്രീ", "ക്കു", "ട്ട", "ൻ"]);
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

test("multi-line short lines widen the box and stay within 9:16 with the taller line height", () => {
  const message = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n");
  const story = layoutStoryCard({ message, measure: makeMeasure(0.6) });

  assert.ok(story.width > STORY_GEOMETRY.minWidth);
  assert.ok(story.width <= STORY_GEOMETRY.maxWidth);
  assert.ok(story.message.fontSize <= STORY_GEOMETRY.message.maxFontSize);
  assert.ok(story.message.fontSize >= STORY_GEOMETRY.message.minFontSize);
  assert.equal(
    story.message.lineHeight,
    Math.round(story.message.fontSize * STORY_GEOMETRY.message.lineHeightRatio),
  );
  assert.ok(story.height <= Math.floor(story.width * STORY_GEOMETRY.maxHeightRatio));
  assert.ok(story.message.top + story.message.height + STORY_GEOMETRY.padding <= story.height);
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

test("isLongStoryMessage offers splitting only for long messages", () => {
  assert.equal(isLongStoryMessage("short message"), false);
  assert.equal(isLongStoryMessage("നി".repeat(STORY_SPLIT.minChars - 1)), false);
  assert.equal(isLongStoryMessage("നി".repeat(STORY_SPLIT.minChars)), true);
});

test("splitStoryMessage prefers paragraph boundaries before splitting inside paragraphs", () => {
  const paragraphs = [
    "First paragraph stays whole here.",
    "Second paragraph is also long.",
    "Third paragraph is another one.",
  ];
  const parts = splitStoryMessage(paragraphs.join("\n\n"), { maxPartChars: 40 });
  assert.deepEqual(parts, paragraphs);
});

test("splitStoryMessage falls back from sentences to line breaks and words", () => {
  const sentences = "This is sentence one. This is sentence two. This is sentence three.";
  const sentenceParts = splitStoryMessage(sentences, { maxPartChars: 46 });
  assert.deepEqual(sentenceParts, [
    "This is sentence one. This is sentence two.",
    "This is sentence three.",
  ]);
  assert.equal(nonWhitespace(sentenceParts.join("")), nonWhitespace(sentences));

  const lines = "line one without punctuation\nline two without punctuation\nline three";
  const lineParts = splitStoryMessage(lines, { maxPartChars: 60 });
  assert.ok(lineParts.length > 1);
  assert.ok(lineParts.every((part) => graphemeLength(part) <= 60));
  assert.equal(nonWhitespace(lineParts.join("")), nonWhitespace(lines));
  assert.ok(lineParts[0].includes("\n"), "line break is kept as the split boundary");

  const words =
    "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron";
  const wordParts = splitStoryMessage(words, { maxPartChars: 25 });
  assert.ok(wordParts.length > 1);
  assert.ok(wordParts.every((part) => graphemeLength(part) <= 25));
  assert.equal(wordParts.join(" "), words);
});

test("splitStoryMessage handles Malayalam/Manglish punctuation and little punctuation", () => {
  const malayalam =
    "ഇത് ആദ്യത്തെ വാചകമാണ്. ഇത് രണ്ടാമത്തെ വാചകമാണ്. ഇത് മൂന്നാമത്തെ വാചകമാണ്.";
  const malayalamParts = splitStoryMessage(malayalam, { maxPartChars: 30 });
  assert.ok(malayalamParts.length > 1);
  assert.ok(malayalamParts.every((part) => graphemeLength(part) <= 30));
  assert.equal(nonWhitespace(malayalamParts.join("")), nonWhitespace(malayalam));

  const manglish =
    "ente jeevithathile ettavum valiya sandosham ninne kandappol thanne anu ellam sheriyayi ennu thonni";
  const manglishParts = splitStoryMessage(manglish, { maxPartChars: 30 });
  assert.ok(manglishParts.length > 1);
  assert.ok(manglishParts.every((part) => graphemeLength(part) <= 30));
  assert.equal(manglishParts.join(" "), manglish);
});

test("splitStoryMessage never splits a grapheme unless one word is too long by itself", () => {
  const clusters = ["👨‍👩‍👧‍👦", "🇮🇳", "നി", "ന്റ", "ക്ക", "ശ്രീ"];
  const longWord = clusters.join("").repeat(10);
  const parts = splitStoryMessage(longWord, { maxPartChars: 4 });
  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => graphemeLength(part) <= 4));
  assert.equal(parts.join(""), longWord);
  for (const part of parts) {
    assert.equal(nonWhitespace(part), part);
    for (const grapheme of segmentGraphemes(part)) {
      assert.ok(clusters.includes(grapheme), `whole grapheme: ${grapheme}`);
    }
  }
});

test("splitStoryMessage preserves all non-whitespace text and limits every part", () => {
  for (const [name, sample] of Object.entries(LONG_SAMPLES)) {
    const parts = splitStoryMessage(sample, { maxPartChars: 120 });
    assert.ok(parts.length > 1, `split ${name}`);
    assert.ok(
      parts.every((part) => graphemeLength(part) <= 120),
      `limit ${name}`,
    );
    assert.equal(
      nonWhitespace(parts.join("")),
      nonWhitespace(sample),
      `no text lost or repeated ${name}`,
    );
  }
});

test("layoutStoryParts shares width/font and adds numbered markers across all parts", () => {
  const measure = makeMeasure(0.62);
  const parts = splitStoryMessage(LONG_SAMPLES.english, { maxPartChars: 120 });
  const layouts = layoutStoryParts(parts, { measure });
  assert.equal(layouts.length, parts.length);
  assert.ok(layouts.length > 1);

  const sharedWidth = layouts[0].width;
  const sharedFontSize = layouts[0].message.fontSize;
  for (let index = 0; index < layouts.length; index += 1) {
    const layout = layouts[index];
    assert.equal(layout.width, sharedWidth);
    assert.equal(layout.message.fontSize, sharedFontSize);
    assert.equal(layout.logo.size, STORY_GEOMETRY.logo.size);
    assert.equal(layout.marker.text, `${index + 1}/${layouts.length}`);
    assert.equal(layout.marker.x, STORY_GEOMETRY.padding);
    assert.ok(layout.marker.x < layout.logo.x);
    assert.equal(layout.fits, true);
    assert.ok(layout.height <= STORY_GEOMETRY.maxHeight);
    assert.ok(layout.height <= Math.floor(layout.width * STORY_GEOMETRY.maxHeightRatio));
    assert.ok(layout.message.height <= layout.message.maxHeight + 0.01);
    assert.equal(layout.message.top + layout.message.height + STORY_GEOMETRY.padding, layout.height);
    assert.equal(
      nonWhitespace(layout.message.lines.map((line) => line.text).join("")),
      nonWhitespace(parts[index]),
      `part ${index + 1} preserved`,
    );
  }
});

test("layoutStoryParts fits every split script sample and omits markers for one part", () => {
  const measure = makeMeasure(0.62);
  for (const [name, sample] of Object.entries(LONG_SAMPLES)) {
    const parts = splitStoryMessage(sample, { maxPartChars: 120 });
    const layouts = layoutStoryParts(parts, { measure });
    assert.equal(layouts.length, parts.length, `parts ${name}`);
    for (const [index, layout] of layouts.entries()) {
      assert.equal(layout.fits, true, `fits ${name} ${index}`);
      assert.equal(layout.marker.text, `${index + 1}/${layouts.length}`);
      assert.ok(layout.height <= STORY_GEOMETRY.maxHeight, `height ${name} ${index}`);
      assert.equal(
        nonWhitespace(layout.message.lines.map((line) => line.text).join("")),
        nonWhitespace(parts[index]),
        `no truncation ${name} ${index}`,
      );
    }
  }

  const single = layoutStoryParts(["Hi!"], { measure });
  assert.equal(single.length, 1);
  assert.equal(single[0].marker, null);
});
