import test from "node:test";
import assert from "node:assert/strict";
import { buildSendLink } from "../src/lib/sendLink.js";

test("buildSendLink builds /to/<handle> from the current origin", () => {
  assert.equal(
    buildSendLink("https://gecret.gecapps.workers.dev", "alice"),
    "https://gecret.gecapps.workers.dev/to/alice",
  );
  assert.equal(
    buildSendLink("http://localhost:8787", "student_01"),
    "http://localhost:8787/to/student_01",
  );
  assert.equal(
    buildSendLink("https://gecret.gecapps.workers.dev/", "alice"),
    "https://gecret.gecapps.workers.dev/to/alice",
  );
});

test("buildSendLink encodes handle characters", () => {
  assert.equal(buildSendLink("https://example.test", "a b"), "https://example.test/to/a%20b");
});
