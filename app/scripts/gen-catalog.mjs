// Writes public/markets.json: every Pyth crypto/USD feed a perp can be built on.
// Run from app/: node scripts/gen-catalog.mjs
//
// Source: Pyth's public feed list (https://hermes.pyth.network/v2/price_feeds),
// which needs no API key. Prices themselves come from the API Worker's /prices
// route (Pyth key held as a Worker secret) or, for the feeds Pyth sponsors on
// devnet, straight from their price accounts (lib/pyth.ts).

import { writeFileSync } from "node:fs";

const res = await fetch("https://hermes.pyth.network/v2/price_feeds?asset_type=crypto");
if (!res.ok) throw new Error(`price_feeds: HTTP ${res.status}`);
const feeds = await res.json();

// Stablecoins and other pegged tokens make no sense as perps.
const PEGGED = new Set(["DAI", "BOLD", "EURC", "EURCV", "AUDD", "XSGD", "GHO"]);
const isPegged = (base, name) => base.includes("USD") || PEGGED.has(base) || /(^| )(EURO|DOLLAR|YIELD)( |$)/.test(name);

// Display order: the featured markets, then widely traded coins, then A to Z.
const TOP = [
  "SOL", "BTC", "ETH", "JUP", "XRP", "BNB", "DOGE", "HYPE", "ADA", "TRX", "SUI", "AVAX", "LINK", "TON", "LTC",
  "BCH", "DOT", "XLM", "NEAR", "APT", "UNI", "AAVE", "PYTH", "RAY", "JTO", "BONK", "WIF", "PEPE", "PENGU",
  "TRUMP", "FARTCOIN", "POPCAT", "PUMP", "RENDER", "TAO", "ONDO", "ENA", "ARB", "OP", "INJ", "TIA", "SEI",
  "HNT", "W", "DRIFT", "KMNO", "ORCA", "MET", "JITOSOL", "MSOL", "INF", "JLP", "ZEC", "XMR", "ATOM", "FIL",
];

// Names Pyth spells in a way people would not search for.
const NAMES = {
  AAVE: "Aave", BNB: "BNB", WIF: "dogwifhat", JLP: "Jupiter LP", JITOSOL: "Jito Staked SOL", MSOL: "Marinade Staked SOL",
  INF: "Sanctum Infinity", HYPE: "Hyperliquid", XRP: "XRP", OKB: "OKB", LEO: "LEO", TRX: "TRON", POL: "Polygon",
};

const title = (s) => s.toLowerCase().replace(/(^|[\s.-])([a-z])/g, (_, a, b) => a + b.toUpperCase());

const out = [];
const seen = new Set();
for (const f of feeds) {
  const m = /^Crypto\.([A-Z0-9]+)\/USD$/.exec(f.attributes.symbol ?? "");
  if (!m || f.attributes.quote_currency !== "USD") continue;
  const base = m[1];
  const name = (f.attributes.description ?? base).split(" / ")[0].trim();
  if (isPegged(base, name) || seen.has(base)) continue;
  seen.add(base);
  out.push({ s: base, n: NAMES[base] ?? title(name), id: f.id });
}

const rank = (s) => {
  const i = TOP.indexOf(s);
  return i < 0 ? TOP.length : i;
};
out.sort((a, b) => rank(a.s) - rank(b.s) || a.s.localeCompare(b.s));

writeFileSync(new URL("../public/markets.json", import.meta.url), JSON.stringify(out) + "\n");
console.log(`public/markets.json: ${out.length} markets`);
