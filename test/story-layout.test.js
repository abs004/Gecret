import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  STORY_FONT_STACK,
  STORY_FONT_WEIGHT,
  STORY_GEOMETRY,
  STORY_HEADER_TITLE,
  STORY_LATIN_FONT_FAMILY,
  STORY_MALAYALAM_FONT_FAMILY,
  STORY_SPLIT,
  STORY_SYSTEM_FONT_STACK,
  STORY_TITLE_FONT_FAMILY,
  STORY_TITLE_FONT_STACK,
  STORY_TITLE_FONT_WEIGHT,
  graphemeLength,
  isLongStoryMessage,
  layoutFittedText,
  layoutStoryCard,
  layoutStoryHeader,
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

const WIDE_HEADER = layoutStoryHeader({
  width: STORY_GEOMETRY.maxWidth,
  measure: makeMeasure(0.6),
});

const FITTED_OPTIONS = {
  maxWidth: STORY_GEOMETRY.maxWidth - STORY_GEOMETRY.padding * 2,
  maxHeight:
    STORY_GEOMETRY.maxHeight - STORY_GEOMETRY.padding * 2 - WIDE_HEADER.height,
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

test("story typography uses Fredoka 400 for messages and Poppins 600 for the title", () => {
  assert.equal(STORY_LATIN_FONT_FAMILY, "Fredoka");
  assert.equal(STORY_MALAYALAM_FONT_FAMILY, "Baloo Chettan 2");
  assert.equal(STORY_TITLE_FONT_FAMILY, "Poppins");
  assert.equal(STORY_TITLE_FONT_WEIGHT, 600);
  assert.equal(STORY_FONT_WEIGHT, 400);
  assert.equal(
    STORY_FONT_STACK,
    `"Fredoka", "Baloo Chettan 2", ${STORY_SYSTEM_FONT_STACK}`,
  );
  assert.equal(STORY_TITLE_FONT_STACK, `"Poppins", ${STORY_FONT_STACK}`);
  assert.ok(STORY_FONT_STACK.startsWith('"Fredoka", "Baloo Chettan 2"'));
  assert.ok(STORY_FONT_STACK.includes("Noto Sans Malayalam"));
  assert.ok(STORY_FONT_STACK.includes("Emoji"));
  assert.equal(STORY_GEOMETRY.message.lineHeightRatio, 1.5);
  assert.ok(STORY_GEOMETRY.header.titleFontSize > 30, "header title is larger");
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

test("short messages widen the box to fit the one-line title with balanced padding", () => {
  const measure = makeMeasure(0.6);
  const story = layoutStoryCard({ message: "Hi!", measure });
  const titleWidth = measure(STORY_HEADER_TITLE, STORY_GEOMETRY.header.titleFontSize);

  assert.equal(
    story.width,
    Math.ceil(titleWidth + STORY_GEOMETRY.padding * 2),
    "short cards are widened to the title minimum width",
  );
  assert.ok(story.width > STORY_GEOMETRY.minWidth);
  assert.equal(story.message.fontSize, STORY_GEOMETRY.message.maxFontSize);
  assert.equal(story.message.lines.length, 1);
  assert.equal(story.marker, null);
  assert.ok(story.header, "single cards include the coloured header");

  const { header } = story;
  assert.equal(header.title.text, STORY_HEADER_TITLE);
  assert.equal(header.title.fontSize, STORY_GEOMETRY.header.titleFontSize);
  assert.equal(header.title.lines.length, 1, "title never wraps");
  assert.equal(header.title.lines[0].text, STORY_HEADER_TITLE);
  assert.ok(header.title.lines[0].width <= header.title.maxWidth + 0.01);
  assert.equal(header.title.maxWidth, story.width - STORY_GEOMETRY.padding * 2);
  assert.ok(
    header.title.lines[0].width <= header.title.maxWidth + 0.01,
    "title is never clipped",
  );
  // Title is horizontally and vertically centred with even padding in the header.
  assert.equal(header.title.left, STORY_GEOMETRY.padding);
  assert.equal(header.title.left + header.title.maxWidth / 2, story.width / 2);
  assert.equal(header.title.align, "center");
  assert.equal(header.title.top, STORY_GEOMETRY.padding);
  assert.equal(header.logo, undefined, "story cards have no logo");
  assert.equal(header.divider, undefined, "the divider line is replaced by the colour edge");

  assert.equal(
    header.edge,
    STORY_GEOMETRY.padding * 2 + header.title.height,
    "header band has equal padding above and below the title",
  );
  assert.equal(header.bottom, header.edge + STORY_GEOMETRY.header.messageGap);
  assert.equal(header.title.top + header.title.height / 2, header.edge / 2);
  assert.ok(header.title.top + header.title.height <= header.edge);

  assert.equal(story.message.top, header.bottom);
  assert.equal(story.message.left, STORY_GEOMETRY.padding);
  assert.equal(story.message.maxWidth, story.width - STORY_GEOMETRY.padding * 2);
  assert.equal(story.message.align, "center");
  assert.equal(
    story.message.left + story.message.maxWidth / 2,
    story.width / 2,
    "message lines share the card centre line",
  );
  assert.equal(
    story.message.top - header.edge,
    STORY_GEOMETRY.padding,
    "message area has equal space above the message",
  );
  assert.equal(
    story.height - (story.message.top + story.message.height),
    STORY_GEOMETRY.padding,
    "short messages are vertically balanced in the message area",
  );
  assert.equal(
    story.height,
    STORY_GEOMETRY.padding * 2 + header.height + story.message.height,
  );
  assert.equal(story.message.top + story.message.height + STORY_GEOMETRY.padding, story.height);
  assert.ok(story.height < 450);
});

test("header title is a centred single line, shrinking only when the width cannot fit it", () => {
  const measure = makeMeasure(0.6);
  const titleWidth = measure(STORY_HEADER_TITLE, STORY_GEOMETRY.header.titleFontSize);
  const fittingWidth = Math.ceil(titleWidth + STORY_GEOMETRY.padding * 2);

  const fitting = layoutStoryHeader({ width: fittingWidth, measure });
  assert.equal(fitting.title.lines.length, 1);
  assert.equal(fitting.title.fontSize, STORY_GEOMETRY.header.titleFontSize);
  assert.equal(fitting.title.lines[0].text, STORY_HEADER_TITLE);
  assert.ok(fitting.title.lines[0].width <= fitting.title.maxWidth + 0.01);

  for (const width of [STORY_GEOMETRY.minWidth, 600, STORY_GEOMETRY.maxWidth]) {
    const header = layoutStoryHeader({ width, measure });
    assert.equal(header.title.lines.length, 1, `single line at width ${width}`);
    assert.equal(header.title.lines[0].text, STORY_HEADER_TITLE);
    assert.ok(
      header.title.lines[0].width <= header.title.maxWidth + 0.01,
      `title fits without clipping at width ${width}`,
    );
    assert.equal(header.title.left, STORY_GEOMETRY.padding);
    assert.equal(header.title.maxWidth, width - STORY_GEOMETRY.padding * 2);
    assert.equal(header.title.left + header.title.maxWidth / 2, width / 2);
    assert.equal(header.title.top, STORY_GEOMETRY.padding);
    assert.equal(header.edge, STORY_GEOMETRY.padding * 2 + header.title.height);
    assert.equal(header.title.top + header.title.height / 2, header.edge / 2);
    assert.ok(header.title.top + header.title.height <= header.edge);
    assert.equal(header.logo, undefined, "no logo geometry");
  }

  const narrow = layoutStoryHeader({ width: STORY_GEOMETRY.minWidth, measure });
  const wide = layoutStoryHeader({ width: STORY_GEOMETRY.maxWidth, measure });
  assert.ok(narrow.title.fontSize < STORY_GEOMETRY.header.titleFontSize);
  assert.ok(
    Math.abs(
      narrow.title.lines[0].width -
        measure(STORY_HEADER_TITLE, narrow.title.fontSize),
    ) < 1e-6,
  );
  assert.ok(narrow.title.fontSize < wide.title.fontSize);
  assert.equal(wide.title.fontSize, STORY_GEOMETRY.header.titleFontSize);
  assert.ok(narrow.title.height < wide.title.height);
  assert.ok(narrow.edge < wide.edge);
  assert.throws(() => layoutStoryHeader({ width: 0, measure }));
});

test("a narrow maxWidth caps the card and reduces the title instead of wrapping", () => {
  const measure = makeMeasure(0.6);
  const story = layoutStoryCard({ message: "Hi!", measure, maxWidth: 500 });

  assert.equal(story.width, 500);
  assert.equal(story.header.title.lines.length, 1);
  assert.ok(story.header.title.fontSize < STORY_GEOMETRY.header.titleFontSize);
  assert.ok(story.header.title.lines[0].width <= story.header.title.maxWidth + 0.01);
  assert.equal(
    story.header.title.lines[0].width,
    measure(STORY_HEADER_TITLE, story.header.title.fontSize),
  );
});

test("header title uses the dedicated title measure for its width and minimum card width", () => {
  const messageMeasure = makeMeasure(0.6);
  const titleMeasure = (text, fontSize) => segmentGraphemes(text).length * fontSize;
  const titleWidth = titleMeasure(STORY_HEADER_TITLE, STORY_GEOMETRY.header.titleFontSize);

  const header = layoutStoryHeader({
    width: STORY_GEOMETRY.maxWidth,
    measure: messageMeasure,
    titleMeasure,
  });
  const byMessage = layoutStoryHeader({
    width: STORY_GEOMETRY.maxWidth,
    measure: messageMeasure,
  });
  assert.equal(
    header.title.lines[0].width,
    titleMeasure(header.title.lines[0].text, header.title.fontSize),
    "title width comes from the Poppins title measure",
  );
  assert.ok(header.title.fontSize < byMessage.title.fontSize, "larger title measure shrinks sooner");
  assert.ok(header.title.lines[0].width <= header.title.maxWidth + 0.01);

  const story = layoutStoryCard({
    message: "Hi!",
    measure: messageMeasure,
    titleMeasure,
    maxWidth: 1080,
  });
  assert.equal(
    story.width,
    1080,
    "title width requirement is capped at maxWidth then the font shrinks",
  );
  assert.equal(story.header.title.fontSize, header.title.fontSize);
  assert.ok(story.header.title.lines[0].width <= story.header.title.maxWidth + 0.01);
  assert.ok(
    titleWidth > story.header.title.maxWidth,
    "the preferred title size needed a wider card than maxWidth allows",
  );
});

test("message text keeps line breaks and blank lines in a centred vertical block", () => {
  const measure = makeMeasure(0.6);
  const message = "ആദ്യ വരി\n\n😀 emoji line\nlast line";
  const story = layoutStoryCard({ message, measure });

  assert.deepEqual(
    story.message.lines.map((line) => line.text),
    ["ആദ്യ വരി", "", "😀 emoji line", "last line"],
  );
  assert.equal(story.message.align, "center");
  assert.equal(story.message.left + story.message.maxWidth / 2, story.width / 2);
  assert.equal(story.message.top - story.header.edge, STORY_GEOMETRY.padding);
  assert.equal(
    story.height - (story.message.top + story.message.height),
    STORY_GEOMETRY.padding,
  );
});

test("split parts and photo bounds share the same title-driven width and single-line title", () => {
  const measure = makeMeasure(0.6);
  const titleWidth = measure(STORY_HEADER_TITLE, STORY_GEOMETRY.header.titleFontSize);
  const requiredWidth = Math.ceil(titleWidth + STORY_GEOMETRY.padding * 2);
  const parts = ["Hi!", "Bye!"];

  const regular = layoutStoryParts(parts, { measure });
  const photo = layoutStoryParts(parts, {
    measure,
    maxWidth: 939,
    maxHeight: Math.floor((1920 - 250 * 2) / 1.15),
  });
  for (const layouts of [regular, photo]) {
    assert.equal(layouts.length, 2);
    for (const layout of layouts) {
      assert.equal(layout.width, requiredWidth, "all split parts share the title minimum width");
      assert.equal(layout.message.left + layout.message.maxWidth / 2, layout.width / 2);
      assert.equal(layout.message.align, "center");
    }
    assert.equal(layouts[0].header.title.lines.length, 1);
    assert.equal(layouts[0].header.title.fontSize, STORY_GEOMETRY.header.titleFontSize);
    assert.equal(layouts[1].header, null);
  }

  // When even maxWidth cannot fit the preferred title size, every part shares
  // the capped width and the single title shrinks without wrapping.
  const wideTitleMeasure = (text, fontSize) => segmentGraphemes(text).length * fontSize;
  const cappedSingle = layoutStoryCard({
    message: "Hi!",
    measure,
    titleMeasure: wideTitleMeasure,
    maxWidth: 939,
  });
  const cappedParts = layoutStoryParts(parts, {
    measure,
    titleMeasure: wideTitleMeasure,
    maxWidth: 939,
    maxHeight: Math.floor((1920 - 250 * 2) / 1.15),
  });
  assert.equal(cappedParts.every((layout) => layout.width === cappedSingle.width), true);
  assert.equal(cappedParts[0].width, 939);
  assert.equal(cappedParts[0].header.title.lines.length, 1);
  assert.equal(cappedParts[0].header.title.fontSize, cappedSingle.header.title.fontSize);
  assert.ok(cappedParts[0].header.title.fontSize < STORY_GEOMETRY.header.titleFontSize);
  assert.ok(
    cappedParts[0].header.title.lines[0].width <=
      cappedParts[0].header.title.maxWidth + 0.01,
  );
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
    assert.ok(story.header, `header ${name}`);
    assert.equal(story.message.top, story.header.bottom, `below header ${name}`);
    assert.equal(
      story.header.edge,
      STORY_GEOMETRY.padding * 2 + story.header.title.height,
      `header colour edge ${name}`,
    );
    assert.ok(
      story.header.bottom >= story.header.edge + STORY_GEOMETRY.header.messageGap,
      `header message spacing ${name}`,
    );
    assert.ok(
      story.header.title.top + story.header.title.height <= story.header.edge,
      `title clears colour edge ${name}`,
    );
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
    assert.ok(story.message.fontSize >= 38, `${name} font size ${story.message.fontSize}`);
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

test("split parts: only part 1 has the header; later parts use full height", () => {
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
    assert.equal(layout.marker.text, `${index + 1}/${layouts.length}`);
    assert.equal(layout.marker.x, STORY_GEOMETRY.padding);
    assert.equal(layout.marker.fontSize, STORY_GEOMETRY.marker.fontSize);
    assert.equal(layout.marker.y, layout.height - STORY_GEOMETRY.padding / 2);
    assert.ok(layout.marker.y > layout.message.top + layout.message.height);
    assert.ok(layout.marker.y + layout.marker.fontSize / 2 <= layout.height);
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

    assert.equal(layout.message.align, "center");
    assert.equal(layout.message.left + layout.message.maxWidth / 2, layout.width / 2);
    assert.equal(
      layout.message.top - (index === 0 ? layout.header.edge : 0),
      STORY_GEOMETRY.padding,
      `part ${index + 1} message area top balance`,
    );
    assert.equal(
      layout.height - (layout.message.top + layout.message.height),
      STORY_GEOMETRY.padding,
      `part ${index + 1} message area bottom balance`,
    );

    if (index === 0) {
      assert.ok(layout.header, "part 1 carries the header");
      assert.equal(layout.header.title.text, STORY_HEADER_TITLE);
      assert.equal(layout.header.title.lines.length, 1, "title stays on one line");
      assert.ok(
        layout.header.title.lines[0].width <= layout.header.title.maxWidth + 0.01,
      );
      assert.equal(layout.header.title.left + layout.header.title.maxWidth / 2, layout.width / 2);
      assert.equal(layout.header.title.maxWidth, layout.width - STORY_GEOMETRY.padding * 2);
      assert.equal(layout.header.title.top + layout.header.title.height / 2, layout.header.edge / 2);
      assert.equal(layout.header.logo, undefined, "part 1 has no logo");
      assert.equal(layout.message.top, layout.header.bottom);
      assert.ok(layout.message.top > STORY_GEOMETRY.padding);
    } else {
      assert.equal(layout.header, null, "later parts have no header or colour split");
      assert.equal(
        layout.message.top,
        STORY_GEOMETRY.padding,
        "later parts reserve no empty header space",
      );
      assert.equal(
        layout.height,
        STORY_GEOMETRY.padding * 2 + layout.message.height,
      );
    }
  }
});

test("layoutStoryParts fits every split script sample with header accounting", () => {
  const measure = makeMeasure(0.62);
  for (const [name, sample] of Object.entries(LONG_SAMPLES)) {
    const parts = splitStoryMessage(sample, { maxPartChars: 120 });
    const layouts = layoutStoryParts(parts, { measure });
    assert.equal(layouts.length, parts.length, `parts ${name}`);
    assert.ok(layouts[0].header, `first header ${name}`);
    for (const [index, layout] of layouts.entries()) {
      assert.equal(layout.fits, true, `fits ${name} ${index}`);
      assert.equal(layout.marker.text, `${index + 1}/${layouts.length}`);
      assert.equal(index === 0, Boolean(layout.header));
      assert.ok(layout.height <= STORY_GEOMETRY.maxHeight, `height ${name} ${index}`);
      assert.ok(
        layout.height <= Math.floor(layout.width * STORY_GEOMETRY.maxHeightRatio),
        `9:16 limit ${name} ${index}`,
      );
      assert.ok(
        layout.message.top + layout.message.height + STORY_GEOMETRY.padding <= layout.height,
        `no clipped text ${name} ${index}`,
      );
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
  assert.ok(single[0].header);
});

test("canvas header uses the shared story fonts, theme colours and first-part-only guard", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const canvasSource = readFileSync(path.join(root, "src/lib/storyCanvas.js"), "utf8");
  const layoutSource = readFileSync(path.join(root, "src/lib/storyLayout.js"), "utf8");
  const themesSource = readFileSync(path.join(root, "src/lib/storyThemes.js"), "utf8");

  assert.match(layoutSource, /STORY_HEADER_TITLE = "Send me anonymous messages"/);
  assert.match(layoutSource, /STORY_TITLE_FONT_FAMILY = "Poppins"/);
  assert.match(layoutSource, /STORY_TITLE_FONT_WEIGHT = 600/);
  assert.match(canvasSource, /function drawStoryHeader\(/);
  assert.match(canvasSource, /if \(!header\) return;/);
  assert.match(canvasSource, /ctx\.fillStyle = theme\.headerText;/);
  assert.match(canvasSource, /ctx\.textAlign = "center";/);
  assert.match(
    canvasSource,
    /ctx\.fillText\(line\.text, centerX, baseline\)/,
  );
  assert.match(canvasSource, /ctx\.font = `\$\{titleFont\.weight\} \$\{title\.fontSize\}px \$\{titleFont\.stack\}`/);
  assert.match(canvasSource, /drawStoryHeader\(ctx, header, theme, titleFont\)/);
  assert.match(canvasSource, /theme\.headerBackground/);
  assert.match(canvasSource, /theme\.background/);
  assert.match(canvasSource, /fillGradientRegion/);
  // Message lines (including every wrapped line, blank line and emoji/Malayalam
  // line) are drawn centred on the box's centre line.
  const messageSection = canvasSource.slice(
    canvasSource.indexOf("if (message.lines.length > 0)"),
  );
  assert.match(messageSection, /const messageCenterX = message\.left \+ message\.maxWidth \/ 2;/);
  assert.match(messageSection, /ctx\.textAlign = "center";/);
  assert.match(messageSection, /ctx\.fillStyle = theme\.text;/);
  assert.match(messageSection, /ctx\.fillText\(line\.text, messageCenterX, baseline\)/);
  // The title is no longer passed through wrapText; it is laid out as one line.
  assert.doesNotMatch(layoutSource, /wrapText\(STORY_HEADER_TITLE/);
  // The header/message colour split is clipped to the rounded outer box and
  // the old divider line is gone.
  assert.match(canvasSource, /roundedRectPath\(ctx, 0, 0, width, height, radius\);\s*ctx\.clip\(\);/);
  assert.doesNotMatch(canvasSource, /divider/i);
  // The story card no longer loads or draws any logo.
  assert.doesNotMatch(canvasSource, /logo/i);
  assert.doesNotMatch(layoutSource, /logo/i);
  assert.doesNotMatch(themesSource, /logo/i);
});
