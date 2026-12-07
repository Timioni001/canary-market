import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { readRiskOracle, oddsFor, exampleLtvBps, isStale, RISK_ORACLE, RiskOracleError } from "./risk-oracle.ts";
import { PROGRAM_IDS } from "./ids.ts";

function sample(): Buffer {
  const b = Buffer.alloc(RISK_ORACLE.size);
  RISK_ORACLE.discriminator.copy(b, 0);
  const o = 8;
  b.writeUInt16LE(1, o);
  b[o + 2] = 1; b[o + 4] = 3; b[o + 5] = 3;
  b.writeUInt32LE(2_000, o + 8); b.writeUInt32LE(1_500, o + 12);
  b.writeBigUInt64LE(100n, o + 48);
  [200, 500, 1_000].forEach((t, i) => b.writeUInt32LE(t, o + 128 + i * 4));
  [900, 3_600, 14_400].forEach((h, j) => b.writeUInt32LE(h, o + 152 + j * 4));
  b.writeUInt16LE(3_300, o + 176 + (1 * 6 + 1) * 2);
  b.writeUInt32LE(7_500, o + 248 + 4 * 4);
  return b;
}

test("risk oracle reader matches the Rust crate", () => {
  const o = readRiskOracle(PROGRAM_IDS.riskController, sample());
  assert.equal(o.scoreBps, 2_000);
  assert.equal(oddsFor(o, 500, 3_600), 3_300);
  assert.equal(oddsFor(o, 700, 3_600), undefined);
  assert.equal(o.depthUnits.length, 9);
  assert.equal(o.depthUnits[4], 7_500);
  assert.ok(!isStale(o, 200n, 150n) && isStale(o, 300n, 150n));
  assert.equal(exampleLtvBps(o, 8_000), 6_400);
  assert.equal(exampleLtvBps({ ...o, state: 3 }, 8_000), 0);
  assert.equal(exampleLtvBps({ ...o, stale: true }, 8_000), 0);
});

test("risk oracle reader refuses the wrong owner, size, discriminator and version", () => {
  const b = sample();
  assert.throws(() => readRiskOracle(Keypair.generate().publicKey, b), RiskOracleError);
  assert.throws(() => readRiskOracle(PROGRAM_IDS.riskController, b.subarray(0, RISK_ORACLE.size - 1)), /too short/);
  const bad = Buffer.from(b); bad[0] ^= 1;
  assert.throws(() => readRiskOracle(PROGRAM_IDS.riskController, bad), /discriminator/);
  const v2 = Buffer.from(b); v2[8] = 2;
  assert.throws(() => readRiskOracle(PROGRAM_IDS.riskController, v2), /version 2/);
});
