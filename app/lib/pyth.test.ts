import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { MAX_AGE_SECS, PYTH_FEEDS, PYTH_PUSH_ORACLE, PYTH_RECEIVER, isFresh, mergePrices, readPrices } from "./pyth.ts";
import { parsePythPriceUpdate } from "./rpc.ts";

/** A PriceUpdateV2 account as pyth-solana-receiver lays it out (134 bytes). */
function account(feedId: string, price: bigint, expo: number, publishTime: number, full = true): Uint8Array {
  const d = new Uint8Array(134);
  const v = new DataView(d.buffer);
  let o = 8 + 32;
  if (full) { d[o] = 1; o += 1; } else { d[o] = 0; d[o + 1] = 3; o += 2; }
  d.set(Buffer.from(feedId, "hex"), o); o += 32;
  v.setBigInt64(o, price, true); o += 8;
  v.setBigUint64(o, 1_250_000n, true); o += 8;
  v.setInt32(o, expo, true); o += 4;
  v.setBigInt64(o, BigInt(publishTime), true);
  return d;
}

test("price feed accounts are the shard 0 PDAs of each feed id", () => {
  const shard = Buffer.alloc(2);
  for (const [symbol, f] of Object.entries(PYTH_FEEDS)) {
    const [pda] = PublicKey.findProgramAddressSync([shard, Buffer.from(f.feedId, "hex")], new PublicKey(PYTH_PUSH_ORACLE));
    assert.equal(pda.toBase58(), f.account, symbol);
  }
});

test("parses both verification levels", () => {
  const id = PYTH_FEEDS["SOL-PERP"].feedId;
  for (const full of [true, false]) {
    const p = parsePythPriceUpdate(account(id, 6_213_466_900n, -8, 1_800_000_000, full));
    assert.ok(p);
    assert.equal(p.feedId, id);
    assert.ok(Math.abs(p.price - 62.134669) < 1e-9);
    assert.ok(Math.abs(p.conf - 0.0125) < 1e-12);
    assert.equal(p.publishTime, 1_800_000_000);
  }
});

test("keeps only receiver-owned accounts for the expected feed", () => {
  const sol = PYTH_FEEDS["SOL-PERP"].feedId;
  const btc = PYTH_FEEDS["BTC-PERP"].feedId;
  const symbols = ["SOL-PERP", "BTC-PERP", "ETH-PERP", "JUP-PERP"];
  const prices = readPrices([
    { owner: PYTH_RECEIVER, data: account(sol, 6_200_000_000n, -8, 1) },
    { owner: PYTH_RECEIVER, data: account(sol, 6_200_000_000n, -8, 1) }, // wrong feed for BTC
    { owner: "11111111111111111111111111111111", data: account(btc, 1n, -8, 1) }, // wrong owner
    null,
  ], symbols);
  assert.deepEqual(Object.keys(prices), ["SOL-PERP"]);
  assert.equal(prices["SOL-PERP"].price, 62);
  assert.equal(prices["SOL-PERP"].via, "devnet");
});

test("prices older than the limit are not fresh", () => {
  const now = 2_000_000_000;
  assert.equal(isFresh({ price: 1, conf: 0, publishTime: now - 5 }, now), true);
  assert.equal(isFresh({ price: 1, conf: 0, publishTime: now - MAX_AGE_SECS - 1 }, now), false);
  assert.equal(isFresh(undefined, now), false);
});

test("merging keeps the more recent price for each coin", () => {
  const api = { "SOL-PERP": { price: 151, conf: 0.1, publishTime: 1_700_000_010, via: "api" as const } };
  const devnet = {
    "SOL-PERP": { price: 150, conf: 0.1, publishTime: 1_700_000_000, via: "devnet" as const },
    "JUP-PERP": { price: 0.9, conf: 0.001, publishTime: 1_700_000_005, via: "devnet" as const },
  };
  const merged = mergePrices({}, api, devnet);
  assert.equal(merged["SOL-PERP"].via, "api");
  assert.equal(merged["JUP-PERP"].via, "devnet");
  // A newer devnet read replaces an older API price.
  const later = mergePrices(merged, { "SOL-PERP": { ...devnet["SOL-PERP"], publishTime: 1_700_000_020 } });
  assert.equal(later["SOL-PERP"].price, 150);
  assert.equal(later["JUP-PERP"].price, 0.9);
});
