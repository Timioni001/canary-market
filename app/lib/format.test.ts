import { test } from "node:test";
import assert from "node:assert/strict";
import { fmtPrice, priceDecimals } from "./format.ts";

test("prices keep their existing look from $1 up", () => {
  assert.equal(fmtPrice(46647.2), "46,647");
  assert.equal(fmtPrice(62.0712), "62.07");
  assert.equal(fmtPrice(1.24936), "1.2494");
  assert.equal(fmtPrice(0.21391), "0.2139");
});

test("small prices keep four significant digits without exponents", () => {
  assert.equal(fmtPrice(0.0000238330), "0.00002383");
  assert.equal(fmtPrice(1.563e-7), "0.0000001563");
  assert.equal(priceDecimals(0.0424435), 5);
  assert.equal(priceDecimals(0), 2);
  assert.equal(fmtPrice(Number.NaN), "n/a");
});
