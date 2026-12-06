import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { ceilDiv, floorDiv, fromNumber, mulDown, mulUp, toUnitsDown, toUnitsUp, fromBps, SCALE } from "./fp.ts";
import { health, isLiquidatable, marginRatio, type MarketRiskView } from "./health.ts";
import { feedPda, marketId, poolPda, riskPda, marginPda, exchangePda, taskPda } from "./pda.ts";

test("fixed point rounds in the system's favor", () => {
  assert.equal(floorDiv(-7n, 2n), -4n);
  assert.equal(ceilDiv(7n, 2n), 4n);
  assert.equal(mulDown(fromNumber(1.5), fromNumber(2)), fromNumber(3));
  assert.ok(mulUp(1n, 1n) === 1n && mulDown(1n, 1n) === 0n);
  assert.equal(toUnitsDown(1_999_999n), 1n);
  assert.equal(toUnitsUp(1_000_001n), 2n);
});

test("health matches the engine's portfolio margin", () => {
  const v = (index: number, mark: number): MarketRiskView => ({
    index, mark: fromNumber(mark), imWeight: fromBps(500), mmWeight: fromBps(300),
    maxLeverage: 20n * SCALE, marginMult: SCALE, cumFunding: 0n,
  });
  const slots = [
    { market: 0, base: fromNumber(10), quote: fromNumber(1000), lastCumFunding: 0n },
    { market: 1, base: fromNumber(-20), quote: fromNumber(-1000), lastCumFunding: 0n },
  ];
  const h = health(fromNumber(200), slots, [v(0, 100), v(1, 50)]);
  assert.equal(h.maintenance, fromNumber(60)); // same as engine test
  assert.equal(isLiquidatable(h), false);
  const crashed = health(fromNumber(200), slots, [v(0, 85), v(1, 50)]);
  assert.equal(isLiquidatable(crashed), true);
  assert.ok(marginRatio(crashed) < 1);
});

test("PDAs are deterministic and distinct", () => {
  const feed = feedPda(marketId("SOL-PERP"));
  assert.ok(PublicKey.isOnCurve(feed.toBytes()) === false);
  assert.notEqual(poolPda(feed, 200, 0, 900).toBase58(), poolPda(feed, 500, 0, 900).toBase58());
  assert.notEqual(riskPda(feed).toBase58(), feed.toBase58());
  const ex = exchangePda();
  assert.equal(marginPda(ex, feed).toBase58(), marginPda(ex, feed).toBase58());
  assert.notEqual(taskPda(feed, 0).toBase58(), taskPda(feed, 1).toBase58());
});

test("pyth sponsored SOL/USD feed account", async () => {
  const { pythPriceFeedAccount } = await import("./pda.ts");
  const { PYTH_SOL_USD } = await import("./ids.ts");
  // Pyth's published SOL/USD price feed account (shard 0).
  assert.equal(pythPriceFeedAccount(PYTH_SOL_USD).toBase58(), "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
});
