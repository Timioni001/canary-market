import { test } from "node:test";
import assert from "node:assert/strict";
import { plan, atRisk, type Snapshot } from "./plan.ts";

const base: Snapshot = { slot: 1_000, now: 10_000, feeds: [], risks: [], markets: [], accounts: [], pools: [] };

test("stale feeds and risk markets are refreshed, fresh ones are not", () => {
  const p = plan({
    ...base,
    feeds: [{ key: "F1", lastSlot: 999 }, { key: "F2", lastSlot: 990 }],
    risks: [{ key: "R1", feed: "F1", lastSlot: 995 }, { key: "R2", feed: "F2", lastSlot: 980 }],
  });
  assert.deepEqual(p.map((t) => t.key), ["oracle:F2", "risk:R2"]);
});

test("liquidations, events, funding", () => {
  const p = plan({
    ...base,
    accounts: [
      { key: "A", equity: 90n, maintenance: 100n },
      { key: "B", equity: 110n, maintenance: 100n },
      { key: "C", equity: 0n, maintenance: 0n },
    ],
    markets: [{ key: "M", index: 0, fundingLastTs: 9_900, queueCount: 3 }],
  });
  assert.deepEqual(p.map((t) => t.key), ["liquidate:A", "events:M", "funding:M"]);
});

test("pools are frozen, then settled once the window is finalized", () => {
  const pool = { key: "P", windowEnd: 10_100, freezeSecs: 300, finalized: false };
  assert.equal(plan({ ...base, pools: [{ ...pool, status: 0 }] })[0].action, "freeze");
  assert.equal(plan({ ...base, pools: [{ ...pool, status: 1 }] }).length, 0, "window still open");
  const late = { ...base, now: 10_200 };
  assert.equal(plan({ ...late, pools: [{ ...pool, status: 1, finalized: true }] })[0].action, "settle");
  assert.equal(plan({ ...late, pools: [{ ...pool, status: 2, finalized: true }] }).length, 0);
});

test("at-risk accounts sorted by margin ratio", () => {
  const r = atRisk([
    { key: "x", equity: 120n, maintenance: 100n },
    { key: "y", equity: 105n, maintenance: 100n },
    { key: "z", equity: 300n, maintenance: 100n },
  ]);
  assert.deepEqual(r.map((a) => a.key), ["y", "x"]);
});

test("vaults auto-protect at or above their state, within budget, rate limited", () => {
  const v = { key: "V", risk: "R", stateMin: 1, lastProtectTs: 0, budgetLeft: 100n };
  const at = (state: number, over: Partial<typeof v> = {}) => plan({ ...base, riskState: { R: state }, vaults: [{ ...v, ...over }] });
  assert.equal(at(0).length, 0);
  assert.equal(at(1)[0].kind, "protect");
  assert.equal(at(2, { budgetLeft: 0n }).length, 0);
  assert.equal(at(2, { lastProtectTs: 9_990 }).length, 0);
});

test("Desert Mode stops ordinary cranks but keeps the event crank", () => {
  const p = plan({
    ...base,
    exchange: { desert: true, insurance: 0n, adlDeficit: 0n },
    accounts: [{ key: "A", equity: 90n, maintenance: 100n }],
    feeds: [{ key: "F", lastSlot: 0 }],
    risks: [{ key: "R", feed: "F", lastSlot: 0 }],
    markets: [{ key: "M", index: 0, fundingLastTs: 0, queueCount: 2 }],
  });
  assert.deepEqual(p.map((t) => t.key), ["events:M"]);
});

test("vault backstop runs only when insurance is empty and a deficit is open", () => {
  const s = { ...base, backstopVaults: ["V"] };
  assert.deepEqual(plan({ ...s, exchange: { desert: false, insurance: 0n, adlDeficit: 5n } }).map((t) => t.key), ["backstop:V"]);
  assert.deepEqual(plan({ ...s, exchange: { desert: false, insurance: 1n, adlDeficit: 5n } }), []);
  assert.deepEqual(plan({ ...s, exchange: { desert: false, insurance: 0n, adlDeficit: 0n } }), []);
});

test("solvency root is posted on its interval", () => {
  assert.deepEqual(plan({ ...base, solvencyTs: 0 }).map((t) => t.key), ["solvency"]);
  assert.deepEqual(plan({ ...base, solvencyTs: 9_900 }), []);
  assert.deepEqual(plan(base), [], "not planned without a solvency snapshot");
});
