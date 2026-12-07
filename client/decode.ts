/**
 * Decoders for the zero-copy accounts (MarketFeed, OrderBook, EventQueue).
 * Anchor's TS coder handles Borsh accounts; these are bytemuck layouts, so
 * we read them by offset. Offsets are pinned by the Rust layout tests
 * (MarketFeed 7112 bytes, OrderBook 9272, EventQueue 13368).
 */
import { PublicKey } from "@solana/web3.js";

const DISC = 8;
const pk = (b: Buffer, o: number) => new PublicKey(b.subarray(o, o + 32));

export interface FeedHealth {
  lastSlot: bigint; lastTs: bigint; trading: bigint; reference: bigint;
  deviationBps: number; confBps: number; divergenceStreak: number; updates: bigint;
  /** Sources in the last reference median, and whether Switchboard was one of them. */
  sources: number; sbUsed: boolean;
}
/** A staked keeper that publishes reference prices (U2). */
export interface Publisher { authority: PublicKey; keeper: PublicKey; stake: bigint; price: bigint; ts: bigint; strikes: number; active: boolean }
export interface Observation { slot: bigint; ts: bigint; trading: bigint; reference: bigint; deviationBps: number; confBps: number }
export interface FeedWindow { start: bigint; end: bigint; lastObsTs: bigint; maxDevBps: number; maxGapSecs: number; active: boolean }
export interface MarketFeed {
  admin: PublicKey; switchboardFeed: PublicKey; pythFeedId: string; marketId: string;
  maxAgeSecs: bigint; maxRefStalenessSlots: bigint; maxGapSecs: bigint; demoPrice: bigint;
  maxConfBps: number; alertBps: number; head: number; count: number; demoMode: boolean;
  health: FeedHealth; observations: Observation[]; windows: FeedWindow[];
  sbWeight: bigint; minPublisherStake: bigint; maxPubAgeSecs: bigint; slashDevBps: number; strikeLimit: number; minSources: number;
  publishers: Publisher[];
}

export const FEED = { size: 7112, health: DISC + 168, ring: DISC + 224, obs: 40, ringLen: 128, windows: DISC + 5344, window: 40, maxWindows: 24, config: DISC + 6304, publishers: DISC + 6336, publisher: 96, maxPublishers: 8 };

function health(b: Buffer, o: number): FeedHealth {
  return {
    lastSlot: b.readBigUInt64LE(o), lastTs: b.readBigInt64LE(o + 8), trading: b.readBigInt64LE(o + 16), reference: b.readBigInt64LE(o + 24),
    deviationBps: b.readUInt32LE(o + 32), confBps: b.readUInt32LE(o + 36), divergenceStreak: b.readUInt16LE(o + 40), updates: b.readBigUInt64LE(o + 48),
    sources: b[o + 42], sbUsed: b[o + 43] === 1,
  };
}

export function decodeFeed(b: Buffer): MarketFeed {
  if (b.length < FEED.size) throw new Error(`feed account too small: ${b.length}`);
  const o = DISC;
  const head = b.readUInt32LE(o + 152), count = b.readUInt32LE(o + 156);
  const observations: Observation[] = [];
  // Oldest first.
  for (let k = 0; k < count; k++) {
    const i = (head - count + k + FEED.ringLen) % FEED.ringLen;
    const p = FEED.ring + i * FEED.obs;
    observations.push({ slot: b.readBigUInt64LE(p), ts: b.readBigInt64LE(p + 8), trading: b.readBigInt64LE(p + 16), reference: b.readBigInt64LE(p + 24), deviationBps: b.readUInt32LE(p + 32), confBps: b.readUInt32LE(p + 36) });
  }
  const windows: FeedWindow[] = [];
  for (let i = 0; i < FEED.maxWindows; i++) {
    const p = FEED.windows + i * FEED.window;
    windows.push({ start: b.readBigInt64LE(p), end: b.readBigInt64LE(p + 8), lastObsTs: b.readBigInt64LE(p + 16), maxDevBps: b.readUInt32LE(p + 24), maxGapSecs: b.readUInt32LE(p + 28), active: b[p + 32] === 1 });
  }
  const publishers: Publisher[] = [];
  for (let i = 0; i < FEED.maxPublishers; i++) {
    const p = FEED.publishers + i * FEED.publisher;
    publishers.push({ authority: pk(b, p), keeper: pk(b, p + 32), stake: b.readBigUInt64LE(p + 64), price: b.readBigInt64LE(p + 72), ts: b.readBigInt64LE(p + 80), strikes: b.readUInt16LE(p + 88), active: b[p + 90] === 1 });
  }
  const c = FEED.config;
  return {
    admin: pk(b, o), switchboardFeed: pk(b, o + 32), pythFeedId: b.subarray(o + 64, o + 96).toString("hex"),
    marketId: b.subarray(o + 96, o + 112).toString("utf8").replace(/\0+$/, ""),
    maxAgeSecs: b.readBigInt64LE(o + 112), maxRefStalenessSlots: b.readBigUInt64LE(o + 120), maxGapSecs: b.readBigInt64LE(o + 128), demoPrice: b.readBigInt64LE(o + 136),
    maxConfBps: b.readUInt32LE(o + 144), alertBps: b.readUInt32LE(o + 148), head, count, demoMode: b[o + 160] === 1,
    health: health(b, FEED.health), observations, windows,
    sbWeight: b.readBigUInt64LE(c), minPublisherStake: b.readBigUInt64LE(c + 8), maxPubAgeSecs: b.readBigInt64LE(c + 16),
    slashDevBps: b.readUInt32LE(c + 24), strikeLimit: b.readUInt16LE(c + 28), minSources: b[c + 30], publishers,
  };
}

/** Mirrors MarketFeed::window_result. */
export function windowFinalized(f: MarketFeed, index: number, start: bigint, end: bigint): boolean | null {
  const w = f.windows[index];
  if (!w || !w.active || w.start !== start || w.end !== end) return null;
  return f.health.lastTs >= end && w.lastObsTs >= end;
}

export interface BookOrder { id: bigint; owner: PublicKey; price: bigint; size: bigint; clientId: bigint; reduceOnly: boolean }
export interface OrderBook { market: PublicKey; nextId: bigint; bids: BookOrder[]; asks: BookOrder[] }
export const BOOK = { size: 9272, order: 72, depth: 64 };

function order(b: Buffer, p: number): BookOrder {
  return { id: b.readBigUInt64LE(p), owner: pk(b, p + 8), price: b.readBigUInt64LE(p + 40), size: b.readBigUInt64LE(p + 48), clientId: b.readBigUInt64LE(p + 56), reduceOnly: b[p + 64] === 1 };
}

/** Bids best (highest) first, asks best (lowest) first, as stored. */
export function decodeBook(b: Buffer): OrderBook {
  if (b.length < BOOK.size) throw new Error(`book account too small: ${b.length}`);
  const o = DISC;
  const nb = b.readUInt32LE(o + 40), na = b.readUInt32LE(o + 44);
  const bidsAt = o + 48, asksAt = bidsAt + BOOK.depth * BOOK.order;
  return {
    market: pk(b, o), nextId: b.readBigUInt64LE(o + 32),
    bids: Array.from({ length: nb }, (_, i) => order(b, bidsAt + i * BOOK.order)),
    asks: Array.from({ length: na }, (_, i) => order(b, asksAt + i * BOOK.order)),
  };
}

export interface QueuedFill { maker: PublicKey; taker: PublicKey; makerOrderId: bigint; price: bigint; size: bigint; seq: bigint; takerSide: number }
export interface EventQueue { market: PublicKey; head: number; count: number; seq: bigint; events: QueuedFill[] }
export const QUEUE = { size: 13368, event: 104, len: 128 };

/** Pending events in queue order. */
export function decodeQueue(b: Buffer): EventQueue {
  if (b.length < QUEUE.size) throw new Error(`queue account too small: ${b.length}`);
  const o = DISC;
  const head = b.readUInt32LE(o + 32), count = b.readUInt32LE(o + 36);
  const at = o + 48;
  const events: QueuedFill[] = [];
  for (let k = 0; k < count; k++) {
    const p = at + ((head + k) % QUEUE.len) * QUEUE.event;
    events.push({ maker: pk(b, p), taker: pk(b, p + 32), makerOrderId: b.readBigUInt64LE(p + 64), price: b.readBigUInt64LE(p + 72), size: b.readBigUInt64LE(p + 80), seq: b.readBigUInt64LE(p + 88), takerSide: b[p + 96] });
  }
  return { market: pk(b, o), head, count, seq: b.readBigUInt64LE(o + 40), events };
}

/** Aggregate a side into price levels for the depth chart. */
export function levels(orders: BookOrder[]): { price: bigint; size: bigint; orders: number }[] {
  const out: { price: bigint; size: bigint; orders: number }[] = [];
  for (const o of orders) {
    const last = out[out.length - 1];
    if (last && last.price === o.price) { last.size += o.size; last.orders++; }
    else out.push({ price: o.price, size: o.size, orders: 1 });
  }
  return out;
}
