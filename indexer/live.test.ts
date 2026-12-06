import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey } from "@solana/web3.js";
import { BN } from "../client/anchor.ts";
import { liveState } from "./main.ts";
import type { World } from "../keeper/chain.ts";

const k = () => Keypair.generate().publicKey;
const E12 = (x: number) => new BN(BigInt(Math.round(x * 1e6)) * 1_000_000n + "");

test("live document joins markets, risk surface, vaults and account health", () => {
  const feed = k(), risk = k(), market = k(), pool = k(), exchange = k();
  const pools = Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => PublicKey.default));
  pools[1][0] = pool;
  const w: World = {
    exchange,
    exchangeAccount: { insurance: E12(5_000), feePool: E12(10), totalCollateral: E12(100_000), adlDeficit: E12(0) },
    feeds: new Map([[feed.toBase58(), { key: feed, feed: { marketId: "SOL-PERP", demoMode: true, health: { trading: 150n, reference: 149n, deviationBps: 67, confBps: 4, divergenceStreak: 2, lastSlot: 9n } } as any }]]),
    risks: [{ publicKey: risk, account: { feed, state: 1, ema: E12(0.4), lastScore: E12(0.45), lastSurface: E12(0.5), lastDeviation: E12(0.1), lastConf: E12(0), lastStreak: E12(0.2), maxLeverage: E12(10), marginMult: E12(1.2), oiCapLive: E12(1e6), accountCapLive: E12(1e5), reduceOnly: 0, nThresholds: 3, nHorizons: 3, thresholdsBps: [200, 500, 1000], horizonsSecs: [900, 3600, 14400], pools } }],
    markets: [{ publicKey: market, account: { index: 0, feed, riskMarket: risk, mark: E12(150), cumFunding: E12(0), oiLong: E12(10), oiShort: E12(10), volume: new BN(0), mmWeight: E12(0.03), imWeight: E12(0.05) } }],
    margins: [{ publicKey: k(), account: { owner: k(), collateral: E12(100), slots: [{ market: 0, active: 1, base: E12(5), quote: E12(700), lastCumFunding: E12(0) }] } }],
    pools: [{ publicKey: pool, account: { u: new BN("-1281551565545"), status: 0, outcome: 0, windowEnd: new BN(4_000_000_000), l0: E12(1000), volume: new BN(5) } }],
    vaults: [{ publicKey: k(), account: { kind: 0, riskMarket: risk, lastNav: E12(50_000), seniorValue: E12(40_000), juniorValue: E12(10_000), budgetBps: 100, epochSpent: E12(0), nHoldings: 0 } }],
  } as any; // eslint-disable-line @typescript-eslint/no-explicit-any
  const doc = liveState(w, 123);
  const m = doc.markets[0];
  assert.equal(m.symbol, "SOL-PERP");
  assert.equal(m.risk!.state, 1);
  assert.equal(m.risk!.cells[1][0].thresholdBps, 500);
  assert.ok(Math.abs(m.risk!.cells[1][0].priceYes - 0.1) < 1e-3);
  assert.equal(m.risk!.cells[0][0], null);
  assert.equal(doc.exchange!.insurance, (5_000n * 10n ** 12n).toString());
  // equity = 100 + 5 * 150 - 700 = 150; maintenance = 5 * 150 * 0.03 * 1.2 = 27
  assert.equal(doc.accounts[0].equity, (150n * 10n ** 12n).toString());
  assert.equal(doc.accounts[0].maintenance, (27n * 10n ** 12n).toString());
});
