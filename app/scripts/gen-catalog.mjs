// Writes public/markets.json: the classic coins the app lists, with their Pyth feed ids.
// Run from app/: node scripts/gen-catalog.mjs
//
// Feed ids come from Pyth's public feed list (https://hermes.pyth.network/v2/price_feeds),
// which needs no API key. Prices come from the API Worker's /prices route (Pyth key held
// as a Worker secret) or, for the coins Pyth updates on devnet, from their price accounts
// (lib/pyth.ts).

import { writeFileSync } from "node:fs";

// Display order: the four featured markets, then the largest coins, then Solana staples.
const CLASSIC = [
  ["SOL", "Solana"], ["BTC", "Bitcoin"], ["ETH", "Ethereum"], ["JUP", "Jupiter"],
  ["XRP", "XRP"], ["BNB", "BNB"], ["DOGE", "Dogecoin"], ["ADA", "Cardano"], ["TRX", "TRON"],
  ["AVAX", "Avalanche"], ["LINK", "Chainlink"], ["TON", "Toncoin"], ["SUI", "Sui"], ["DOT", "Polkadot"],
  ["LTC", "Litecoin"], ["BCH", "Bitcoin Cash"], ["XLM", "Stellar"], ["NEAR", "NEAR Protocol"],
  ["APT", "Aptos"], ["UNI", "Uniswap"], ["AAVE", "Aave"],
  ["PYTH", "Pyth Network"], ["RAY", "Raydium"], ["JTO", "Jito"], ["BONK", "Bonk"], ["WIF", "dogwifhat"],
];

const res = await fetch("https://hermes.pyth.network/v2/price_feeds?asset_type=crypto");
if (!res.ok) throw new Error(`price_feeds: HTTP ${res.status}`);
const feeds = await res.json();
const ids = new Map();
for (const f of feeds) {
  const m = /^Crypto\.([A-Z0-9]+)\/USD$/.exec(f.attributes.symbol ?? "");
  if (m && f.attributes.quote_currency === "USD") ids.set(m[1], f.id);
}

const missing = CLASSIC.filter(([s]) => !ids.has(s)).map(([s]) => s);
if (missing.length) throw new Error(`no Pyth crypto/USD feed for: ${missing.join(", ")}`);

const out = CLASSIC.map(([s, n]) => ({ s, n, id: ids.get(s) }));
writeFileSync(new URL("../public/markets.json", import.meta.url), JSON.stringify(out) + "\n");
console.log(`public/markets.json: ${out.length} markets`);
