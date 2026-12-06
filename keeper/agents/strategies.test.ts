import { test } from "node:test";
import assert from "node:assert/strict";
import { mmQuotes, momentum, realizedVol, fairBreachOdds, canaryTrade, informedSignal } from "./strategies.ts";

test("market maker quotes straddle mid, widen with risk, skew against inventory", () => {
  const base = { mid: 100, spreadBps: 20, stepBps: 10, levels: 2, size: 10, inventory: 0, maxInventory: 100, riskState: 0 };
  const q = mmQuotes(base);
  assert.equal(q.length, 4);
  assert.ok(q.filter((x) => x.side === 0).every((x) => x.price < 100));
  assert.ok(q.filter((x) => x.side === 1).every((x) => x.price > 100));
  const wide = mmQuotes({ ...base, riskState: 2 });
  assert.ok(wide[1].price - wide[0].price > q[1].price - q[0].price);
  const long = mmQuotes({ ...base, inventory: 50 });
  assert.ok(long[0].size < 10 && long[1].size === 10, "long: smaller bids");
  assert.ok(long[1].price < q[1].price, "long: cheaper asks");
});

test("momentum follows trend", () => {
  const up = Array.from({ length: 40 }, (_, i) => 100 * (1 + i * 0.002));
  assert.equal(momentum(up), 1);
  assert.equal(momentum(up.slice().reverse()), -1);
  assert.equal(momentum(Array(40).fill(100)), 0);
});

test("fair odds rise with horizon, vol and current deviation; fall with threshold", () => {
  const sigma = 0.02 / Math.sqrt(3600); // 2% per hour
  const p = (t: number, h: number, s = sigma, now = 0) => fairBreachOdds(t, h, s, now);
  assert.ok(p(500, 3600) < p(200, 3600));
  assert.ok(p(500, 900) < p(500, 14_400));
  assert.ok(p(500, 3600) < p(500, 3600, sigma * 2));
  assert.ok(p(500, 3600) < p(500, 3600, sigma, 400));
  assert.equal(p(500, 3600, sigma, 600), 0.999);
  assert.ok(realizedVol([100, 101, 100, 101, 100], 1) > 0);
});

test("canary MM trades toward fair; informed buys above current deviation", () => {
  assert.equal(canaryTrade(0.1, 0.2, 0.03, 5), 5);
  assert.equal(canaryTrade(0.3, 0.2, 0.03, 5), -5);
  assert.equal(canaryTrade(0.21, 0.2, 0.03, 5), 0);
  assert.equal(informedSignal([10, 60, 120, 260], [200, 500, 1000]), 500);
  assert.equal(informedSignal([300, 60, 20, 10], [200, 500, 1000]), null);
  assert.equal(informedSignal([1, 2, 3, 4], [200]), null, "too small to act on");
});
