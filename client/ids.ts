import { PublicKey } from "@solana/web3.js";

/** Program IDs. Keep in step with declare_id! and Anchor.toml (`anchor keys sync`). */
export const PROGRAM_IDS = {
  oracleAggregator: new PublicKey("4rmAi3ygWHetQCfg9Rqds3V4Pq8rKCRJ4zHRKKtmp6of"),
  canary: new PublicKey("2VxK5A71vnb4D6poxRtmLTT3F98cXbFDbuxc4GMK7qMg"),
  riskController: new PublicKey("Dt3dkCjtbpLuQEVQ3qpjGdbMpGpsi66KhcLQ3uKQa8gr"),
  perpEngine: new PublicKey("9wJukMuMTPekLpkk8hEaLByJgUceY1NxWHeuBjFpmAgm"),
  protection: new PublicKey("kxqjWoGFG2f37Jy4MGLK5PVTwzBRPjxtpgQzamNBscQ"),
  keeperRegistry: new PublicKey("C5f4VWRmDd8yJkoXVjrCM5h7JS62iz9jJd8W5e4dmrBa"),
} as const;

/** Pyth SOL/USD price feed id (same on every cluster). */
export const PYTH_SOL_USD = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";

/** Canary grid used by the demo market, matching the brief's example. */
export const THRESHOLDS_BPS = [200, 500, 1000] as const;
export const HORIZONS_SECS = [900, 3600, 14400] as const;

/** Task kinds, matching keeper_registry::logic::TaskKind. */
export const TASK = { OracleUpdate: 0, RiskUpdate: 1, Funding: 2, Events: 3, Settle: 4 } as const;
