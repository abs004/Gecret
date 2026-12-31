import test from "node:test";
import assert from "node:assert/strict";
import { formatMessageDay } from "../src/lib/messageDay.js";

test("formatMessageDay shows Today and Yesterday using UTC days", () => {
  const now = new Date("2026-12-31T23:59:00Z");
  assert.equal(formatMessageDay("2026-12-31", now), "Today");
  assert.equal(formatMessageDay("2026-12-30", now), "Yesterday");
  assert.equal(formatMessageDay("2026-12-31", new Date("2026-12-31T00:00:00Z")), "Today");
  assert.equal(formatMessageDay("2026-12-30", new Date("2026-12-31T00:00:00Z")), "Yesterday");
});

test("formatMessageDay handles month and year boundaries as Yesterday", () => {
  assert.equal(formatMessageDay("2026-12-31", new Date("2027-01-01T00:00:00Z")), "Yesterday");
  assert.equal(formatMessageDay("2026-02-28", new Date("2026-03-01T12:00:00Z")), "Yesterday");
  assert.equal(formatMessageDay("2024-02-29", new Date("2024-03-01T12:00:00Z")), "Yesterday");
});

test("formatMessageDay shows a short date for this year and adds the year when older", () => {
  const now = new Date("2026-12-31T12:00:00Z");
  assert.equal(formatMessageDay("2026-12-28", now), "28 Dec");
  assert.equal(formatMessageDay("2026-01-05", now), "5 Jan");
  assert.equal(formatMessageDay("2025-12-28", now), "28 Dec 2025");
  assert.equal(formatMessageDay("2025-12-31", new Date("2026-01-01T01:00:00Z")), "Yesterday");
});

test("formatMessageDay ignores the time of day in now and tolerates invalid days", () => {
  assert.equal(formatMessageDay("2026-12-28", new Date("2026-12-31T23:59:59Z")), "28 Dec");
  assert.equal(formatMessageDay("not-a-day", new Date("2026-12-31T12:00:00Z")), "not-a-day");
  assert.equal(formatMessageDay("", new Date("2026-12-31T12:00:00Z")), "");
});
