import { test } from "node:test";
import assert from "node:assert/strict";
import { cdf, invCdf, poolAt, quoteBuy, quoteSell, priceOf, optimizeHedge, perpLossCurve, yUnit } from "./math.ts";

test("cdf matches tables", () => {
  assert.ok(Math.abs(cdf(1) - 0.841344746) < 2e-7);
  assert.ok(Math.abs(cdf(-1.96) - 0.024997895) < 2e-7);
  assert.ok(Math.abs(invCdf(0.975) - 1.96) < 1e-4);
});

test("pm-AMM y(0) = L * phi(0) and quotes are consistent", () => {
  assert.ok(Math.abs(yUnit(0) - 0.398942280) < 1e-9);
  const p = poolAt(0.3, 1000);
  const c = quoteBuy(p, "yes", 50);
  assert.ok(c > 0.3 * 50 && c < 50);
  const k = quoteSell({ ...p, u: p.u + 50 / p.l }, "yes", 50);
  assert.ok(Math.abs(k - c) < 1e-9, "sell after buy returns cost");
  assert.ok(Math.abs(priceOf(p, "yes") + priceOf(p, "no") - 1) < 1e-12);
});

test("hedge staircase matches Rust test vector", () => {
  const s = perpLossCurve(10_000, 1_000, 0.03, 0.01, [0, 200, 500, 750, 1_000, 2_000]);
  const plan = optimizeHedge(s, [
    { thresholdBps: 200, price: 0.2 },
    { thresholdBps: 500, price: 0.08 },
    { thresholdBps: 1_000, price: 0.02 },
  ], 0.8, 2_000);
  assert.deepEqual(plan.shares.map(Math.round), [400, 400, 0]);
  assert.ok(Math.abs(plan.cost - 112) < 1e-9);
  assert.equal(plan.worstLoss, 1_000);
});
