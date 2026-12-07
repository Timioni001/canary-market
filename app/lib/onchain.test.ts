import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Keypair, PublicKey } from "@solana/web3.js";
import { TRADE_IX, decodeMargin, decodePerpMarket, placeOrderIx, depositIx, createMarginAccountIx } from "./onchain.ts";
import { exchangeAddress, marginAddress, PERP_ENGINE } from "./desert.ts";

const disc = (name: string) => [...createHash("sha256").update(`global:${name}`).digest().subarray(0, 8)];
const w128 = (b: Buffer, o: number, v: bigint) => { const x = BigInt.asUintN(128, v); b.writeBigUInt64LE(x & ((1n << 64n) - 1n), o); b.writeBigUInt64LE(x >> 64n, o + 8); };
const FP = 1_000_000_000_000n;

test("instruction discriminators match the Anchor names", () => {
  assert.deepEqual([...TRADE_IX.createMarginAccount], disc("create_margin_account"));
  assert.deepEqual([...TRADE_IX.deposit], disc("deposit"));
  assert.deepEqual([...TRADE_IX.placeOrder], disc("place_order"));
});

test("perp market decoder follows the PerpMarket field order", () => {
  const d = Buffer.alloc(600);
  const keys = [1, 2, 3, 4, 5].map((i) => new PublicKey(new Uint8Array(32).fill(i)));
  keys.forEach((k, i) => k.toBuffer().copy(d, 8 + 32 * i)); // exchange, feed, risk, book, queue
  d.writeUInt16LE(3, 168);
  w128(d, 170, FP / 100n); w128(d, 186, FP / 100n); w128(d, 202, FP / 10n); w128(d, 278, 59n * FP);
  const m = decodePerpMarket(d);
  assert.equal(m.feed.toBase58(), keys[1].toBase58());
  assert.equal(m.riskMarket.toBase58(), keys[2].toBase58());
  assert.equal(m.book.toBase58(), keys[3].toBase58());
  assert.equal(m.eventQueue.toBase58(), keys[4].toBase58());
  assert.deepEqual([m.index, m.tickSize, m.lotSize, m.imWeight, m.mark], [3, 0.01, 0.01, 0.1, 59]);
});

test("margin decoder reads active slots only", () => {
  const d = Buffer.alloc(8 + 32 + 32 + 16 + 8 * 83 + 16);
  w128(d, 72, 250n * FP);
  const o = 88 + 2 * 83;
  d.writeUInt16LE(4, o); d[o + 2] = 1; w128(d, o + 3, -2n * FP); w128(d, o + 19, 120n * FP);
  const m = decodeMargin(d);
  assert.equal(m.collateral, 250);
  assert.deepEqual(m.slots, [{ market: 4, base: -2, quote: 120 }]);
});

test("instructions carry the expected accounts and data", () => {
  const owner = Keypair.generate().publicKey;
  const ex = { collateralMint: Keypair.generate().publicKey, vault: Keypair.generate().publicKey } as any;
  const margin = marginAddress(exchangeAddress(), owner);
  const c = createMarginAccountIx(owner);
  assert.equal(c.programId.toBase58(), PERP_ENGINE.toBase58());
  assert.equal(c.keys[1].pubkey.toBase58(), margin.toBase58());
  const dep = depositIx(owner, ex, 1_500_000n);
  assert.equal(dep.data.length, 16);
  assert.equal(dep.data.readBigUInt64LE(8), 1_500_000n);
  const m = { feed: owner, riskMarket: owner, book: owner, eventQueue: owner, index: 0, tickSize: 0.01, lotSize: 0.01, imWeight: 0.1, mark: 59 };
  const p = placeOrderIx({ owner, ex, market: owner, m, args: { side: 1, orderType: 3, priceTicks: 5_800n, sizeLots: 170n }, others: [[owner, owner, owner]] });
  assert.equal(p.data.length, 8 + 2 + 24 + 1);
  assert.deepEqual([p.data[8], p.data[9]], [1, 3]);
  assert.equal(p.data.readBigUInt64LE(10), 5_800n);
  assert.equal(p.data.readBigUInt64LE(18), 170n);
  assert.equal(p.keys.length, 9 + 3);
  assert.equal(p.keys[8].isSigner, true);
});

test("Shield: discriminator, pool layout and instruction data", async () => {
  const { SHIELD_IX, decodePool, executeHedgeIx } = await import("./onchain.ts");
  assert.deepEqual([...SHIELD_IX.executeHedge], disc("execute_hedge"));
  const d = Buffer.alloc(300);
  const keys = [1, 2, 3, 4, 5, 6].map((i) => new PublicKey(new Uint8Array(32).fill(i)));
  keys.forEach((k, i) => k.toBuffer().copy(d, 8 + 32 * i)); // feed, creator, collateral, yes, no, vault
  d.writeUInt32LE(500, 200); d[204] = 2; d.writeBigInt64LE(1_000n, 205); d.writeBigInt64LE(4_600n, 213);
  const p = decodePool(d);
  assert.deepEqual([p.feed, p.collateralMint, p.yesMint, p.noMint, p.vault].map((k) => k.toBase58()), [0, 2, 3, 4, 5].map((i) => keys[i].toBase58()));
  assert.deepEqual([p.thresholdBps, p.windowStart, p.windowEnd], [500, 1_000, 4_600]);
  const owner = Keypair.generate().publicKey;
  const ix = executeHedgeIx({ owner, market: owner, collateralMint: keys[2], legs: [{ pool: owner, p }], alphaBps: 8_000, worstDriftBps: 1_500, shares: [7n], maxCosts: [3n] });
  assert.equal(ix.keys.length, 7 + 6);
  assert.equal(ix.data.length, 8 + 4 + 4 + (4 + 8) * 2 + 8);
  assert.equal(ix.data.readUInt32LE(8), 8_000);
  assert.equal(ix.data.readBigUInt64LE(ix.data.length - 8), 3n);
});
