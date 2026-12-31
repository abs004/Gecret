import test from "node:test";
import assert from "node:assert/strict";
import {
  STORY_DOWNLOAD_DELAY_MS,
  makeStoryFilename,
  runSequentialDownloads,
  waitForDownloadDelay,
} from "../src/lib/storyDownload.js";

test("makeStoryFilename names split parts gecret-1-of-3.png and keeps single names", () => {
  assert.equal(makeStoryFilename("alice", 0, 3), "gecret-1-of-3.png");
  assert.equal(makeStoryFilename("alice", 1, 3), "gecret-2-of-3.png");
  assert.equal(makeStoryFilename("alice", 2, 3), "gecret-3-of-3.png");
  assert.equal(makeStoryFilename("alice", 9, 12), "gecret-10-of-12.png");
  assert.equal(makeStoryFilename("alice", 0, 1), "gecret-story-alice.png");
  assert.equal(makeStoryFilename("a b/c!", 0, 1), "gecret-story-abc.png");
  assert.equal(makeStoryFilename("", 0, 1), "gecret-story-owner.png");
});

test("runSequentialDownloads triggers every part in order with ~500ms waits and progress", async () => {
  const events = [];
  const delays = [];
  const progress = [];
  const parts = [
    { url: "blob:one", name: "gecret-1-of-3.png" },
    { url: "blob:two", name: "gecret-2-of-3.png" },
    { url: "blob:three", name: "gecret-3-of-3.png" },
  ];

  const completed = await runSequentialDownloads({
    parts,
    onProgress: (value) => {
      progress.push(`${value.current}/${value.total}`);
      events.push(`progress:${value.current}/${value.total}`);
    },
    wait: async (ms) => {
      delays.push(ms);
      events.push(`wait:${ms}`);
    },
    trigger: (part) => {
      events.push(`trigger:${part.name}:${part.url}`);
    },
  });

  assert.equal(completed, true);
  assert.deepEqual(delays, [STORY_DOWNLOAD_DELAY_MS, STORY_DOWNLOAD_DELAY_MS]);
  assert.deepEqual(progress, ["1/3", "2/3", "3/3"]);
  assert.deepEqual(events, [
    "progress:1/3",
    "trigger:gecret-1-of-3.png:blob:one",
    `wait:${STORY_DOWNLOAD_DELAY_MS}`,
    "progress:2/3",
    "trigger:gecret-2-of-3.png:blob:two",
    `wait:${STORY_DOWNLOAD_DELAY_MS}`,
    "progress:3/3",
    "trigger:gecret-3-of-3.png:blob:three",
  ]);
});

test("runSequentialDownloads stops after the dialog closes mid-sequence", async () => {
  let cancelled = false;
  const triggered = [];

  const completed = await runSequentialDownloads({
    parts: ["one", "two", "three"],
    onProgress: () => {},
    trigger: (part) => triggered.push(part),
    isCancelled: () => cancelled,
    wait: async () => {
      cancelled = true;
    },
  });

  assert.equal(completed, false);
  assert.deepEqual(triggered, ["one"]);
});

test("runSequentialDownloads ignores repeat taps not started and stops on trigger failure", async () => {
  assert.equal(
    await runSequentialDownloads({ parts: [], trigger: () => assert.fail("no trigger") }),
    false,
  );

  const triggered = [];
  await assert.rejects(
    runSequentialDownloads({
      parts: ["one", "two", "three"],
      trigger: (part) => {
        triggered.push(part);
        if (part === "two") throw new Error("boom");
      },
      wait: async () => {},
    }),
    /boom/,
  );
  assert.deepEqual(triggered, ["one", "two"]);
});

test("waitForDownloadDelay resolves immediately when already aborted or aborted later", async () => {
  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  await waitForDownloadDelay(5000, alreadyAborted.signal);

  const controller = new AbortController();
  const started = Date.now();
  const pending = waitForDownloadDelay(5000, controller.signal);
  controller.abort();
  await pending;
  assert.ok(Date.now() - started < 1000);
});
