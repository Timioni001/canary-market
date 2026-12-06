import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { decodeFeed, decodeBook, decodeQueue, levels, windowFinalized, FEED, BOOK, QUEUE } from "./decode.ts";

test("feed decoder reads health, ring order and windows", () => {
  const b = Buffer.alloc(FEED.size);
  Buffer.from("SOL-PERP").copy(b, 8 + 96);
  b.writeUInt32LE(1, 8 + 152); // head (next write) = 1
  b.writeUInt32LE(2, 8 + 156); // count = 2 → slots 127 then 0
  const obs = (i: number, slot: number) => b.writeBigUInt64LE(BigInt(slot), FEED.ring + i * FEED.obs);
  obs(127, 10); obs(0, 11);
  b.writeBigUInt64LE(11n, FEED.health);
  b.writeBigInt64LE(5_000n, FEED.health + 8);
  b.writeUInt32LE(612, FEED.health + 32);
  b.writeUInt16LE(7, FEED.health + 40);
  const w = FEED.windows + 3 * FEED.window;
  b.writeBigInt64LE(1_000n, w); b.writeBigInt64LE(4_000n, w + 8); b.writeBigInt64LE(4_100n, w + 16); b.writeUInt32LE(650, w + 24); b[w + 32] = 1;
  const f = decodeFeed(b);
  assert.equal(f.marketId, "SOL-PERP");
  assert.deepEqual(f.observations.map((o) => o.slot), [10n, 11n]);
  assert.equal(f.health.deviationBps, 612);
  assert.equal(f.health.divergenceStreak, 7);
  assert.equal(f.windows[3].maxDevBps, 650);
  assert.equal(windowFinalized(f, 3, 1_000n, 4_000n), true);
  assert.equal(windowFinalized(f, 3, 1_000n, 9_000n), null);
});

test("book and queue decoders", () => {
  const owner = Keypair.generate().publicKey;
  const b = Buffer.alloc(BOOK.size);
  b.writeUInt32LE(2, 8 + 40);
  for (const [i, price] of [[0, 100n], [1, 100n]] as const) {
    const p = 8 + 48 + i * BOOK.order;
    b.writeBigUInt64LE(BigInt(i + 1), p); owner.toBuffer().copy(b, p + 8); b.writeBigUInt64LE(price, p + 40); b.writeBigUInt64LE(5n, p + 48);
  }
  const book = decodeBook(b);
  assert.equal(book.bids.length, 2);
  assert.ok(book.bids[0].owner.equals(owner));
  assert.deepEqual(levels(book.bids), [{ price: 100n, size: 10n, orders: 2 }]);

  const q = Buffer.alloc(QUEUE.size);
  q.writeUInt32LE(127, 8 + 32); q.writeUInt32LE(2, 8 + 36);
  q.writeBigUInt64LE(9n, 8 + 48 + 127 * QUEUE.event + 88);
  q.writeBigUInt64LE(10n, 8 + 48 + 0 * QUEUE.event + 88);
  assert.deepEqual(decodeQueue(q).events.map((e) => e.seq), [9n, 10n]);
});
