/**
 * TypeScript reader for the Canary Markets risk oracle (U6). One account per
 * market, written by risk_controller on every update_risk, at the PDA
 * ["risk_oracle", risk_market]. Mirrors crates/canary-risk-oracle: the same
 * checks (owner, discriminator, version) and the same example LTV policy.
 * Version 1 is frozen; a new field means a new version.
 */
import { PublicKey } from "@solana/web3.js";
import { PROGRAM_IDS } from "./ids.ts";

export const RISK_ORACLE = {
  discriminator: Buffer.from([195, 55, 195, 227, 68, 47, 75, 151]),
  version: 1,
  size: 320,
  maxDim: 6,
} as const;

export const RISK_STATE = ["Normal", "Elevated", "Stressed", "Halted"] as const;

export interface RiskOracleV1 {
  version: number;
  /** 0 Normal, 1 Elevated, 2 Stressed, 3 Halted. */
  state: number;
  reduceOnly: boolean;
  stale: boolean;
  liveCells: number;
  scoreBps: number;
  emaBps: number;
  deviationBps: number;
  marginMultBps: number;
  maxLeverageMilli: bigint;
  oiCap: bigint;
  accountCap: bigint;
  slot: bigint;
  unixTs: bigint;
  riskMarket: PublicKey;
  feed: PublicKey;
  thresholdsBps: number[];
  horizonsSecs: number[];
  /** oddsBps[threshold][horizon], YES odds in bps. */
  oddsBps: number[][];
  /** Depth of the first 3 x 3 cells, whole collateral units, row-major. */
  depthUnits: number[];
}

export class RiskOracleError extends Error {}

/** Checks owner, discriminator and version, then decodes. */
export function readRiskOracle(owner: PublicKey, data: Buffer, program: PublicKey = PROGRAM_IDS.riskController): RiskOracleV1 {
  if (!owner.equals(program)) throw new RiskOracleError("wrong owner");
  if (data.length < RISK_ORACLE.size) throw new RiskOracleError("too short");
  if (!data.subarray(0, 8).equals(RISK_ORACLE.discriminator)) throw new RiskOracleError("wrong discriminator");
  const o = 8;
  const version = data.readUInt16LE(o);
  if (version !== RISK_ORACLE.version) throw new RiskOracleError(`unknown version ${version}`);
  const nT = Math.min(data[o + 4], RISK_ORACLE.maxDim), nH = Math.min(data[o + 5], RISK_ORACLE.maxDim);
  const thresholdsBps: number[] = [], horizonsSecs: number[] = [], oddsBps: number[][] = [];
  for (let i = 0; i < nT; i++) thresholdsBps.push(data.readUInt32LE(o + 128 + i * 4));
  for (let j = 0; j < nH; j++) horizonsSecs.push(data.readUInt32LE(o + 152 + j * 4));
  for (let i = 0; i < nT; i++) {
    const row: number[] = [];
    for (let j = 0; j < nH; j++) row.push(data.readUInt16LE(o + 176 + (i * RISK_ORACLE.maxDim + j) * 2));
    oddsBps.push(row);
  }
  return {
    version, state: data[o + 2], reduceOnly: data[o + 3] === 1, stale: data[o + 6] === 1, liveCells: data[o + 7],
    scoreBps: data.readUInt32LE(o + 8), emaBps: data.readUInt32LE(o + 12), deviationBps: data.readUInt32LE(o + 16), marginMultBps: data.readUInt32LE(o + 20),
    maxLeverageMilli: data.readBigUInt64LE(o + 24), oiCap: data.readBigUInt64LE(o + 32), accountCap: data.readBigUInt64LE(o + 40),
    slot: data.readBigUInt64LE(o + 48), unixTs: data.readBigInt64LE(o + 56),
    riskMarket: new PublicKey(data.subarray(o + 64, o + 96)), feed: new PublicKey(data.subarray(o + 96, o + 128)),
    thresholdsBps, horizonsSecs, oddsBps,
    depthUnits: Array.from({ length: 9 }, (_, k) => data.readUInt32LE(o + 248 + k * 4)),
  };
}

export const isStale = (o: RiskOracleV1, nowSlot: bigint, maxSlots: bigint) => nowSlot - o.slot > maxSlots;

/** YES odds for one (threshold, horizon) cell, if it exists. */
export function oddsFor(o: RiskOracleV1, thresholdBps: number, horizonSecs: number): number | undefined {
  const i = o.thresholdsBps.indexOf(thresholdBps), j = o.horizonsSecs.indexOf(horizonSecs);
  return i < 0 || j < 0 ? undefined : o.oddsBps[i][j];
}

/** Same policy as canary_risk_oracle::example_ltv_bps. */
export function exampleLtvBps(o: RiskOracleV1, baseLtvBps: number): number {
  if (o.state >= 3 || o.stale) return 0;
  const room = Math.max(0, 10_000 - Math.max(o.emaBps, o.scoreBps));
  return Math.floor((baseLtvBps * room) / 10_000);
}
