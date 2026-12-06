// Static content for the landing page: sources behind every stat, program
// IDs, and test counts. Keep numbers here so they are easy to audit.

export interface Source { id: string; title: string; publisher: string; date: string; url: string }

export const SOURCES: Source[] = [
  { id: "skh-yahoo", title: "Hyperliquid explains $57 million SK Hynix perp liquidations after oracle anomaly", publisher: "Yahoo Finance (via BeInCrypto)", date: "2026-07-28", url: "https://finance.yahoo.com/markets/crypto/articles/hyperliquid-explains-57-million-sk-114320781.html" },
  { id: "skh-potato", title: "One bad price, 960 liquidations: inside SK Hynix flash crash on Hyperliquid", publisher: "CryptoPotato", date: "2026-07-28", url: "https://cryptopotato.com/one-bad-price-960-liquidations-inside-sk-hynix-flash-crash-on-hyperliquid/" },
  { id: "popcat", title: "Hyperliquid hit by third market manipulation attack in 2025: $5M in bad debt after POPCAT crash", publisher: "Yahoo Finance", date: "2025-11", url: "https://finance.yahoo.com/news/hyperliquid-hit-third-market-manipulation-113215395.html" },
  { id: "jelly", title: "Anatomy of a DEX exploit: Hyperliquid JELLY perp", publisher: "thogiti (GitHub)", date: "2025-03-27", url: "https://github.com/thogiti/thogiti.github.io/blob/master/_posts/2025-03-27-Anatomy-DEX-Exploit-Hyperliquid-Perp-JELLY.md" },
  { id: "rwa-perps", title: "$50M+ lost in RWA perps with zero contract bugs", publisher: "QuillAudits", date: "2026", url: "https://www.quillaudits.com/blog/rwa/rwa-perps-exploits" },
];

export interface Stat { value: string; label: string; source: string }

export const PROBLEM_STATS: Stat[] = [
  { value: "960", label: "accounts liquidated after one bad equity print (SK Hynix perp on Hyperliquid, July 27, 2026, 23:00 UTC; on-chain count, not confirmed by the venue)", source: "skh-potato" },
  { value: "$57M", label: "in long positions liquidated in the same incident, followed by auto-deleveraging of profitable shorts", source: "skh-yahoo" },
  { value: "$4.9M", label: "of bad debt left in a perp vault by a single manipulated market (POPCAT, November 2025)", source: "popcat" },
];

export const PROGRAMS = [
  { name: "Oracle Aggregator", id: "4rmAi3ygWHetQCfg9Rqds3V4Pq8rKCRJ4zHRKKtmp6of", line: "Reads the trading feed and an independent reference. Records drift and gaps per window." },
  { name: "Canary", id: "2VxK5A71vnb4D6poxRtmLTT3F98cXbFDbuxc4GMK7qMg", line: "Prediction markets on feed drift, priced by a pm-AMM, settled on the reference." },
  { name: "Risk Controller", id: "Dt3dkCjtbpLuQEVQ3qpjGdbMpGpsi66KhcLQ3uKQa8gr", line: "Turns the canary surface into one score and smoothed, rate-capped limits." },
  { name: "Perp Engine", id: "9wJukMuMTPekLpkk8hEaLByJgUceY1NxWHeuBjFpmAgm", line: "Order book perps with portfolio margin that read the live limits." },
  { name: "Protection", id: "kxqjWoGFG2f37Jy4MGLK5PVTwzBRPjxtpgQzamNBscQ", line: "One-tap hedges, a tranched LP vault and the insurance fund's canary hedge." },
  { name: "Keeper Registry", id: "C5f4VWRmDd8yJkoXVjrCM5h7JS62iz9jJd8W5e4dmrBa", line: "Staked keepers, paid for useful work and slashed for missed duty." },
] as const;

export const explorer = (id: string) => `https://explorer.solana.com/address/${id}?cluster=devnet`;

export const TESTS = { rust: 100, ts: 38, propertySuites: 4, fuzzTargets: "Trident targets pending" };

export const REPO = "https://github.com/timioni001/canary-market";
