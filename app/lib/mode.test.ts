import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMode } from "./mode-store.ts";

test("new users start in Simple; only a stored 'pro' opens Pro", () => {
  assert.equal(parseMode(null), "simple");
  assert.equal(parseMode(undefined), "simple");
  assert.equal(parseMode(""), "simple");
  assert.equal(parseMode("simple"), "simple");
  assert.equal(parseMode("pro"), "pro");
  assert.equal(parseMode("PRO"), "simple");
});
