/**
 * Proof of Risk (U12). The integer surface formula of zk/risk_score, the
 * prover input it needs, and the instruction that verifies a proof on chain
 * with the risk_verifier program. Same vectors as the Noir tests and
 * crates/canary-math/src/zk.rs.
 */
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { RiskOracleV1 } from "./risk-oracle.ts";

export const RISK_VERIFIER = new PublicKey("4ot5FPHGWwTvA2T8mt92QSS9152Edv1D7JZusPAGJC81");
export const ZK_THRESHOLDS_BPS = [200, 500, 1_000];
export const ZK_HORIZONS_SECS = [900, 3_600, 14_400];
const D0 = 2_000n;
const BASE = [400n, 800n, 1_600n, 160n, 320n, 640n, 80n, 160n, 320n];
const WEIGHT = [516n, 258n, 129n, 1_291n, 645n, 323n, 2_582n, 1_291n, 645n];

/** Surface term of the Canary Score in bps, exactly as the circuit computes it. */
export function surfaceBps(odds: number[], depth: number[]): number {
  if (odds.length !== 9 || depth.length !== 9) throw new Error("need 9 cells");
  const o = odds.map(BigInt), d = depth.map(BigInt);
  let num = 0n, den = 0n;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    let env = 0n;
    for (let i2 = i; i2 < 3; i2++) for (let j2 = 0; j2 <= j; j2++) if (o[i2 * 3 + j2] > env) env = o[i2 * 3 + j2];
    const k = i * 3 + j, base = BASE[k];
    const eff = (d[k] * env + D0 * base) / (d[k] + D0);
    const excess = eff > base ? ((eff - base) * 10_000n) / (10_000n - base) : 0n;
    num += WEIGHT[k] * excess;
    den += WEIGHT[k];
  }
  return Number(num / den);
}

/** The circuit's inputs read from a risk oracle, or null if its grid is not the circuit's. */
export function zkInputs(o: RiskOracleV1): { odds: number[]; depth: number[] } | null {
  const same = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);
  if (!same(o.thresholdsBps, ZK_THRESHOLDS_BPS) || !same(o.horizonsSecs, ZK_HORIZONS_SECS)) return null;
  return { odds: o.oddsBps.flat(), depth: o.depthUnits };
}

export const proverToml = (odds: number[], depth: number[]) =>
  `odds = [${odds.join(", ")}]\ndepth = [${depth.join(", ")}]\n`;

/** risk_verifier instruction: the proof, then the claimed score as u64 LE. */
export function verifyRiskIx(riskOracle: PublicKey, proof: Uint8Array, scoreBps: number): TransactionInstruction {
  const data = Buffer.alloc(proof.length + 8);
  Buffer.from(proof).copy(data, 0);
  data.writeBigUInt64LE(BigInt(scoreBps), proof.length);
  return new TransactionInstruction({ programId: RISK_VERIFIER, keys: [{ pubkey: riskOracle, isSigner: false, isWritable: false }], data });
}

/** The verifier's success log, parsed. */
export function parseVerified(logs: string[]): { scoreBps: number; slot: bigint } | null {
  for (const l of logs) {
    const m = /canary-zk: surface (\d+) bps verified for risk oracle slot (\d+)/.exec(l);
    if (m) return { scoreBps: Number(m[1]), slot: BigInt(m[2]) };
  }
  return null;
}
