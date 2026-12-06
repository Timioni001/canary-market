import { test } from "node:test";
import assert from "node:assert/strict";
import { optimizeHedge, perpLossCurve } from "./hedge.ts";

// Mirrors protection::logic::tests::hedge_requirement_is_recomputed.
test("hedge plan covers alpha of the loss at each next threshold", () => {
  const scen = perpLossCurve(10_000, 1_000, 0.03, 0.01, [0, 200, 500, 1_000, 1_500]);
  const offers = [{ thresholdBps: 200, price: 0.2 }, { thresholdBps: 500, price: 0.08 }, { thresholdBps: 1_000, price: 0.02 }];
  const plan = optimizeHedge(scen, offers, 0.8, 1_500);
  let cum = 0;
  plan.shares.forEach((s, k) => {
    cum += s;
    assert.ok(cum + 1e-9 >= plan.required[k]);
  });
  assert.ok(plan.cost > 0 && plan.cost < plan.worstLoss);
  assert.equal(plan.worstLoss, 1_000, "capped at equity");
});
