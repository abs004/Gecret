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

test("short messages use a compact narrower box with the coloured NGL-style header", () => {
  const measure = makeMeasure();
  const story = layoutStoryCard({ message: "Hi!", measure });

  assert.equal(story.width, STORY_GEOMETRY.minWidth);
  assert.equal(story.message.fontSize, STORY_GEOMETRY.message.maxFontSize);
  assert.equal(story.message.lines.length, 1);
  assert.equal(story.marker, null);
  assert.ok(story.header, "single cards include the coloured header");

  const { header } = story;
  assert.equal(header.title.text, STORY_HEADER_TITLE);
  assert.equal(header.title.fontSize, STORY_GEOMETRY.header.titleFontSize);
  assert.ok(header.title.lines.length > 1, "title wraps on a narrow card");
  assert.ok(
    header.title.lines.every((line) => line.width <= header.title.maxWidth + 0.01),
  );
  assert.equal(
    header.title.maxWidth,
    story.width -
      STORY_GEOMETRY.padding * 2 -
      (STORY_GEOMETRY.logo.size + STORY_GEOMETRY.header.logoGap),
  );
  // Title is left-aligned and its region stops before the right-hand logo.
  assert.equal(header.title.left, STORY_GEOMETRY.padding);
  assert.equal(
    header.logo.x,
    story.width - STORY_GEOMETRY.padding - STORY_GEOMETRY.logo.size,
  );
  assert.equal(header.logo.size, STORY_GEOMETRY.logo.size);
  assert.ok(
    header.title.left + header.title.maxWidth <=
      header.logo.x - STORY_GEOMETRY.header.logoGap + 0.01,
  );
  assert.ok(header.title.top >= STORY_GEOMETRY.padding);
  assert.ok(header.logo.y >= STORY_GEOMETRY.padding);
  assert.equal(header.divider, undefined, "the divider line is replaced by the colour edge");

  assert.equal(
    header.edge,
    STORY_GEOMETRY.padding + header.rowHeight + STORY_GEOMETRY.header.edgeSpacing,
  );
  assert.equal(header.bottom, header.edge + STORY_GEOMETRY.header.messageGap);
  assert.ok(header.title.top + header.title.height <= header.edge);
  assert.ok(header.logo.y + header.logo.size <= header.edge);

  assert.equal(story.message.top, header.bottom);
  assert.equal(story.message.left, STORY_GEOMETRY.padding);
  assert.equal(story.message.maxWidth, story.width - STORY_GEOMETRY.padding * 2);
  assert.equal(
    story.height,
    STORY_GEOMETRY.padding * 2 + header.height + story.message.height,
  );
  assert.equal(story.message.top + story.message.height + STORY_GEOMETRY.padding, story.height);
  assert.ok(story.height < 450);
});

test("header title is left-aligned, wraps without touching the logo and stays one line when wide", () => {
  const measure = makeMeasure(0.6);

  for (const width of [STORY_GEOMETRY.minWidth, STORY_GEOMETRY.maxWidth]) {
    const header = layoutStoryHeader({ width, measure });
    const combined = header.title.lines.map((line) => line.text).join(" ");
    assert.equal(combined.replace(/\s+/g, " "), STORY_HEADER_TITLE);
    assert.ok(
      header.title.lines.every((line) => line.width <= header.title.maxWidth + 0.01),
    );
    assert.equal(header.title.left, STORY_GEOMETRY.padding);
    assert.equal(
      header.title.maxWidth,
      width -
        STORY_GEOMETRY.padding * 2 -
        (STORY_GEOMETRY.logo.size + STORY_GEOMETRY.header.logoGap),
    );
    assert.equal(
      header.logo.x,
      width - STORY_GEOMETRY.padding - STORY_GEOMETRY.logo.size,
    );
    assert.ok(
      header.title.left + header.title.maxWidth <=
        header.logo.x - STORY_GEOMETRY.header.logoGap + 0.01,
    );
    // Logo is vertically centred with the title block in the same row.
    assert.ok(
      Math.abs(
        header.title.top + header.title.height / 2 - (STORY_GEOMETRY.padding + header.rowHeight / 2),
      ) < 0.01,
    );
    assert.ok(
      Math.abs(
        header.logo.y + header.logo.size / 2 - (STORY_GEOMETRY.padding + header.rowHeight / 2),
      ) < 0.01,
    );
    assert.ok(header.title.top + header.title.height <= header.edge);
    assert.ok(header.logo.y + header.logo.size <= header.edge);
    assert.equal(header.edge, STORY_GEOMETRY.padding + header.rowHeight + STORY_GEOMETRY.header.edgeSpacing);
  }

  const narrow = layoutStoryHeader({ width: STORY_GEOMETRY.minWidth, measure });
  const wide = layoutStoryHeader({ width: STORY_GEOMETRY.maxWidth, measure });
  assert.ok(narrow.title.lines.length > 1, "narrow cards wrap the title");
  assert.equal(wide.title.lines.length, 1, "wide cards keep the title on one line");
  assert.ok(narrow.rowHeight > wide.rowHeight);
  assert.throws(() => layoutStoryHeader({ width: 0, measure }));
});

test("header title uses the dedicated title measure for wrapping and card layout", () => {
  const messageMeasure = makeMeasure(0.6);
  const titleMeasure = (text, fontSize) => segmentGraphemes(text).length * fontSize;
  const header = layoutStoryHeader({
    width: STORY_GEOMETRY.minWidth,
    measure: messageMeasure,
    titleMeasure,
  });
  const byMessage = layoutStoryHeader({
    width: STORY_GEOMETRY.minWidth,
    measure: messageMeasure,
  });
  assert.ok(
    header.title.lines.every(
      (line) => Math.abs(line.width - titleMeasure(line.text, header.title.fontSize)) < 1e-6,
    ),
    "title widths come from the Poppins title measure",
  );
  assert.ok(header.title.lines.length >= byMessage.title.lines.length);
  assert.ok(header.rowHeight >= byMessage.rowHeight);

  const story = layoutStoryCard({
    message: "Hi!",
    measure: messageMeasure,
    titleMeasure,
  });
  assert.ok(
    story.header.title.lines.every(
      (line) => Math.abs(line.width - titleMeasure(line.text, story.header.title.fontSize)) < 1e-6,
    ),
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
      STORY_GEOMETRY.padding +
        story.header.rowHeight +
        STORY_GEOMETRY.header.edgeSpacing,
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

    if (index === 0) {
      assert.ok(layout.header, "part 1 carries the header");
      assert.equal(layout.header.title.text, STORY_HEADER_TITLE);
      assert.equal(layout.header.logo.size, STORY_GEOMETRY.logo.size);
      assert.equal(layout.message.top, layout.header.bottom);
      assert.ok(layout.message.top > STORY_GEOMETRY.padding);
      assert.ok(
        layout.header.title.left + layout.header.title.maxWidth <=
          layout.header.logo.x - STORY_GEOMETRY.header.logoGap + 0.01,
      );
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

  assert.match(layoutSource, /STORY_HEADER_TITLE = "Send me anonymous messages"/);
  assert.match(layoutSource, /STORY_TITLE_FONT_FAMILY = "Poppins"/);
  assert.match(layoutSource, /STORY_TITLE_FONT_WEIGHT = 600/);
  assert.match(canvasSource, /function drawStoryHeader\(/);
  assert.match(canvasSource, /if \(!header\) return;/);
  assert.match(canvasSource, /ctx\.fillStyle = theme\.text;/);
  assert.match(canvasSource, /ctx\.textAlign = "left";/);
  assert.match(canvasSource, /ctx\.font = `\$\{titleFont\.weight\} \$\{title\.fontSize\}px \$\{titleFont\.stack\}`/);
  assert.match(canvasSource, /drawStoryHeader\(ctx, header, logo, theme, titleFont\)/);
  assert.match(canvasSource, /theme\.headerBackground/);
  assert.match(canvasSource, /theme\.background/);
  assert.match(canvasSource, /fillGradientRegion/);
  // The header/message colour split is clipped to the rounded outer box and
  // the old divider line is gone.
  assert.match(canvasSource, /roundedRectPath\(ctx, 0, 0, width, height, radius\);\s*ctx\.clip\(\);/);
  assert.doesNotMatch(canvasSource, /divider/i);
});
