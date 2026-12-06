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
  name: string;
  /** Feed id from https://docs.pyth.network/price-feeds/price-feed-ids */
  feedId: string;
  /** PDA of [shard 0 as u16 LE, feed id] under the push oracle. Checked in pyth.test.ts. */
  account: string;
}

/**
 * Classic coins whose feeds Pyth keeps updated on devnet, found by scanning
 * every crypto/USD feed's devnet account on 2026-12-06. Every other coin needs
 * the API Worker's /prices route, which holds a Pyth API key.
 */
export const PYTH_FEEDS: Record<string, PythFeed> = {
  "SOL-PERP": { pair: "SOL/USD", name: "Solana", feedId: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d", account: "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE" },
  "BTC-PERP": { pair: "BTC/USD", name: "Bitcoin", feedId: "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43", account: "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo" },
  "ETH-PERP": { pair: "ETH/USD", name: "Ethereum", feedId: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace", account: "42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC" },
  "JUP-PERP": { pair: "JUP/USD", name: "Jupiter", feedId: "0a0408d619e9380abad35060f9192039ed5042fa6f82301d0e48bb52be830996", account: "7dbob1psH1iZBS7qPsm3Kwbf5DzSXK8Jyg31CTgTnxH5" },
  "PYTH-PERP": { pair: "PYTH/USD", name: "Pyth Network", feedId: "0bbf28e9a841a1cc788f6a361b17ca072d0ea3098a1e5df1c3922d06719579ff", account: "8vjchtMuJNY4oFQdTi8yCe6mhCaNBFaUbktT482TpLPS" },
  "RAY-PERP": { pair: "RAY/USD", name: "Raydium", feedId: "91568baa8beb53db23eb3fb7f22c6e8bd303d103919e19733f2bb642d3e7987a", account: "Hhipna3EoWR7u8pDruUg8RxhP5F6XLh6SEHMVDmZhWi8" },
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
  /** Read from a devnet price account, or served by the API Worker from Pyth's Hermes API. */
  via?: "devnet" | "api";
}

export function isFresh(p: LivePrice | undefined, nowSecs = Date.now() / 1000): p is LivePrice {
  return !!p && nowSecs - p.publishTime <= MAX_AGE_SECS;
}

/** Merges price sets, keeping the more recent price for each symbol. */
export function mergePrices(...sets: Record<string, LivePrice>[]): Record<string, LivePrice> {
  const out: Record<string, LivePrice> = {};
  for (const set of sets) {
    for (const [symbol, p] of Object.entries(set)) {
      const have = out[symbol];
      if (!have || p.publishTime > have.publishTime) out[symbol] = p;
    }
  }
  return out;
}

/** Keeps only accounts the receiver owns, for the expected feed, with a positive price. */
export function readPrices(accounts: ({ owner: string; data: Uint8Array } | null)[], symbols: string[]): Record<string, LivePrice> {
  const out: Record<string, LivePrice> = {};
  accounts.forEach((a, i) => {
    const feed = PYTH_FEEDS[symbols[i]];
    if (!a || !feed || a.owner !== PYTH_RECEIVER) return;
    const p = parsePythPriceUpdate(a.data);
    if (p && p.feedId === feed.feedId && p.price > 0) out[symbols[i]] = { price: p.price, conf: p.conf, publishTime: p.publishTime, via: "devnet" };
  });
  return out;
}

/** One getMultipleAccounts call for every market. */
export async function fetchLivePrices(): Promise<Record<string, LivePrice>> {
  const symbols = Object.keys(PYTH_FEEDS);
  return readPrices(await getAccounts(symbols.map((s) => PYTH_FEEDS[s].account)), symbols);
}
