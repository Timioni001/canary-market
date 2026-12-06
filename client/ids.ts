import { PublicKey } from "@solana/web3.js";

/** Program IDs. Keep in step with declare_id! and Anchor.toml (`anchor keys sync`). */
export const PROGRAM_IDS = {
  oracleAggregator: new PublicKey("ASeYF3d13EnNW9witTBxpsrrioLcywQ4HGPS1sVqviyk"),
  canary: new PublicKey("3Mqz3BsNzT4fNBkALBh9pXUc92bFiamWBzmgCWdsubPx"),
  riskController: new PublicKey("5XPoBeJK3udoBLkHGYPGLkV6bZMVxXeG1HU1MNY98M26"),
  perpEngine: new PublicKey("4wPL4GWm4nXnivfZYpVKxQ4Rcwh362C7AygDs5cAB3ph"),
  protection: new PublicKey("934xZ1NLcTbxxqAaKDcK5Z69v4Myg8wgVw5C7BN6JEse"),
  keeperRegistry: new PublicKey("5TxNXmTgDPfpR4yWRW1VTHnfm3Xkae3C3q5nRb6TRYRy"),
} as const;

/** Pyth SOL/USD price feed id (same on every cluster). */
export const PYTH_SOL_USD = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";

/** Canary grid used by the demo market, matching the brief's example. */
export const THRESHOLDS_BPS = [200, 500, 1000] as const;
export const HORIZONS_SECS = [900, 3600, 14400] as const;

/** Task kinds, matching keeper_registry::logic::TaskKind. */
export const TASK = { OracleUpdate: 0, RiskUpdate: 1, Funding: 2, Events: 3, Settle: 4 } as const;
