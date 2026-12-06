import { PublicKey } from "@solana/web3.js";
import { PROGRAM_IDS as P } from "./ids.ts";

const enc = (s: string) => Buffer.from(s);
const u16 = (v: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
const u32 = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
const i64 = (v: bigint | number) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return b; };
const pda = (seeds: Buffer[], program: PublicKey) => PublicKey.findProgramAddressSync(seeds, program)[0];

/** Market ids are 16-byte labels, e.g. "SOL-PERP" zero-padded. */
export function marketId(label: string): Buffer {
  const b = Buffer.alloc(16);
  Buffer.from(label).copy(b, 0, 0, 16);
  return b;
}

// oracle_aggregator
export const feedPda = (id: Buffer) => pda([enc("feed"), id], P.oracleAggregator);

// canary
export const poolPda = (feed: PublicKey, thresholdBps: number, start: bigint | number, end: bigint | number) =>
  pda([enc("pool"), feed.toBuffer(), u32(thresholdBps), i64(start), i64(end)], P.canary);
export const yesMintPda = (pool: PublicKey) => pda([enc("yes"), pool.toBuffer()], P.canary);
export const noMintPda = (pool: PublicKey) => pda([enc("no"), pool.toBuffer()], P.canary);
export const poolVaultPda = (pool: PublicKey) => pda([enc("vault"), pool.toBuffer()], P.canary);

// risk_controller
export const riskPda = (feed: PublicKey) => pda([enc("risk"), feed.toBuffer()], P.riskController);

// perp_engine
export const exchangePda = () => pda([enc("exchange")], P.perpEngine);
export const exchangeVaultPda = (exchange: PublicKey) => pda([enc("vault"), exchange.toBuffer()], P.perpEngine);
export const perpMarketPda = (index: number) => pda([enc("market"), u16(index)], P.perpEngine);
export const marginPda = (exchange: PublicKey, owner: PublicKey) => pda([enc("margin"), exchange.toBuffer(), owner.toBuffer()], P.perpEngine);

// protection
export const protVaultPda = (risk: PublicKey, kind: 0 | 1) => pda([enc("vault"), risk.toBuffer(), Buffer.from([kind])], P.protection);
export const protTokenPda = (vault: PublicKey) => pda([enc("vtoken"), vault.toBuffer()], P.protection);
export const lpPda = (vault: PublicKey, owner: PublicKey) => pda([enc("lp"), vault.toBuffer(), owner.toBuffer()], P.protection);
export const vaultYesPda = (vault: PublicKey, pool: PublicKey) => pda([enc("vyes"), vault.toBuffer(), pool.toBuffer()], P.protection);
export const vaultNoPda = (vault: PublicKey, pool: PublicKey) => pda([enc("vno"), vault.toBuffer(), pool.toBuffer()], P.protection);

// keeper_registry
export const registryPda = () => pda([enc("registry")], P.keeperRegistry);
export const stakeVaultPda = (reg: PublicKey) => pda([enc("stake"), reg.toBuffer()], P.keeperRegistry);
export const rewardVaultPda = (reg: PublicKey) => pda([enc("rewards"), reg.toBuffer()], P.keeperRegistry);
export const keeperPda = (reg: PublicKey, owner: PublicKey) => pda([enc("keeper"), reg.toBuffer(), owner.toBuffer()], P.keeperRegistry);
export const taskPda = (target: PublicKey, kind: number) => pda([enc("task"), target.toBuffer(), Buffer.from([kind])], P.keeperRegistry);

/**
 * Pyth sponsored price feed account (push oracle), same derivation as
 * `getPriceFeedAccountForProgram` in @pythnetwork/pyth-solana-receiver:
 * seeds [shard u16 LE, feed id], program pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT.
 * Mirrored here because the SDK's ESM build pulls in a broken dependency.
 */
export const PYTH_PUSH_ORACLE = new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");
export function pythPriceFeedAccount(feedIdHex: string, shard = 0, program = PYTH_PUSH_ORACLE): PublicKey {
  const id = Buffer.from(feedIdHex.replace(/^0x/, ""), "hex");
  if (id.length !== 32) throw new Error("Feed ID should be 32 bytes long");
  return pda([u16(shard), id], program);
}
