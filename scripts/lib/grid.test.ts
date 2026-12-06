import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { cellsToRoll, DEFAULT_GRID } from "./grid.ts";

test("empty and expiring cells are rolled", () => {
  const d = PublicKey.default.toBase58();
  const risk = { nThresholds: 2, nHorizons: 2, thresholdsBps: [200, 500], horizonsSecs: [900, 3600], pools: [["A", "B"], [d, "C"]] };
  const ends = new Map([["A", 1_000 + 100], ["B", 1_000 + 3_000], ["C", 1_000 + 299]]);
  const r = cellsToRoll(risk, ends, 1_000);
  // A: 100s left of a 900s window (roll ahead 225) -> roll; B fine; empty cell; C: 299 < 300 -> roll.
  assert.deepEqual(r.map((c) => [c.i, c.j, c.current]), [[0, 0, "A"], [1, 0, null], [1, 1, "C"]]);
});

test("starting odds fall with threshold and rise with horizon", () => {
  const p = DEFAULT_GRID.initPriceBps;
  assert.ok(p(200, 3_600) > p(500, 3_600) && p(500, 3_600) > p(1_000, 3_600));
  assert.ok(p(500, 900) < p(500, 14_400));
  assert.ok(p(1_000, 900) >= 50 && p(200, 14_400) <= 4_000);
});
