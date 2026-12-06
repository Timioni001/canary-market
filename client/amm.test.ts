import { test } from "node:test";
import assert from "node:assert/strict";
import { cdf, poolPriceYes, sharesForBudget, ammFor, NATIVE_PM_AMM } from "./amm.ts";

test("cdf and sizing", () => {
  assert.ok(Math.abs(cdf(0) - 0.5) < 1e-7);
  assert.ok(Math.abs(cdf(1.6448536) - 0.95) < 1e-4);
  assert.ok(Math.abs(poolPriceYes(-1_281_551_565_545n) - 0.1) < 1e-4);
  assert.equal(sharesForBudget(1_000_000n, 0.1), 8_000_000n);
  assert.equal(sharesForBudget(0n, 0.1), 0n);
});

test("ammFor picks the native pm-AMM and rejects unknown backends", () => {
  const amm = ammFor({ ammKind: 0 });
  assert.equal(amm, NATIVE_PM_AMM);
  assert.ok(Math.abs(amm.priceYes({ u: 0n }) - 0.5) < 1e-9);
  assert.equal(ammFor({}), NATIVE_PM_AMM);
  assert.throws(() => ammFor({ ammKind: 1 }));
});
