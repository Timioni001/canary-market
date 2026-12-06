// Live prices from Pyth on Solana devnet. Pyth sponsors updates to one price
// feed account per feed (shard 0 of its push oracle), so reading them takes
// only the devnet RPC the app already uses: no API key and no new host.

import { getAccounts, parsePythPriceUpdate } from "./rpc.ts";

/** The Pyth receiver program owns every genuine price update account. */
export const PYTH_RECEIVER = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";

/** Push oracle program the price feed accounts are derived from. */
export const PYTH_PUSH_ORACLE = "pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT";

export interface PythFeed {
  pair: string;
  /** Feed id from https://docs.pyth.network/price-feeds/price-feed-ids */
  feedId: string;
  /** PDA of [shard 0 as u16 LE, feed id] under the push oracle. Checked in pyth.test.ts. */
  account: string;
}

export const PYTH_FEEDS: Record<string, PythFeed> = {
  "SOL-PERP": { pair: "SOL/USD", feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d", account: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE" },
  "BTC-PERP": { pair: "BTC/USD", feedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", account: "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo" },
  "ETH-PERP": { pair: "ETH/USD", feedId: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace", account: "42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC" },
  "JUP-PERP": { pair: "JUP/USD", feedId: "0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996", account: "7dbob1psH1iZBS7qPsm3Kwbf5DzSXK8Jyg31CTgTnxH5" },
};

/**
 * Older than this, a price is not used and the market falls back to the
 * simulator's price level. Sponsored feeds that move little update about
 * hourly, and Pyth suggests a limit of 300 seconds or more for display.
 */
export const MAX_AGE_SECS = 2 * 60 * 60;

export interface LivePrice {
  price: number;
  conf: number;
  /** Unix seconds. */
  publishTime: number;
}

export function isFresh(p: LivePrice | undefined, nowSecs = Date.now() / 1000): p is LivePrice {
  return !!p && nowSecs - p.publishTime <= MAX_AGE_SECS;
}

/** Keeps only accounts the receiver owns, for the expected feed, with a positive price. */
export function readPrices(accounts: ({ owner: string; data: Uint8Array } | null)[], symbols: string[]): Record<string, LivePrice> {
  const out: Record<string, LivePrice> = {};
  accounts.forEach((a, i) => {
    const feed = PYTH_FEEDS[symbols[i]];
    if (!a || !feed || a.owner !== PYTH_RECEIVER) return;
    const p = parsePythPriceUpdate(a.data);
    if (p && p.feedId === feed.feedId && p.price > 0) out[symbols[i]] = { price: p.price, conf: p.conf, publishTime: p.publishTime };
  });
  return out;
}

/** One getMultipleAccounts call for every market. */
export async function fetchLivePrices(): Promise<Record<string, LivePrice>> {
  const symbols = Object.keys(PYTH_FEEDS);
  return readPrices(await getAccounts(symbols.map((s) => PYTH_FEEDS[s].account)), symbols);
}
