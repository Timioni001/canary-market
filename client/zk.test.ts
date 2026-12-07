import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import { surfaceBps, proverToml, verifyRiskIx, parseVerified, zkInputs, RISK_VERIFIER } from "./zk.ts";
import type { RiskOracleV1 } from "./risk-oracle.ts";

test("surface formula matches the circuit's vectors", () => {
  assert.equal(surfaceBps([400, 800, 1600, 160, 320, 640, 80, 160, 320], Array(9).fill(5000)), 0);
  assert.equal(surfaceBps([1000, 2000, 3500, 300, 800, 1500, 100, 200, 500], Array(9).fill(5000)), 182);
  assert.equal(surfaceBps([9000, 9000, 9500, 6000, 7000, 8000, 4000, 5000, 6000], Array(9).fill(20000)), 5103);
  assert.equal(surfaceBps([400, 800, 1600, 9000, 320, 640, 80, 160, 320], [0, 0, 0, 100000, 0, 0, 0, 0, 0]), 1480);
});

test("prover input matches the committed Prover.toml", () => {
  const committed = readFileSync(new URL("../zk/risk_score/Prover.toml", import.meta.url), "utf8");
  assert.equal(proverToml([1000, 2000, 3500, 300, 800, 1500, 100, 200, 500], Array(9).fill(5000)), committed);
});

test("verify instruction carries the proof then the score", () => {
  const oracle = Keypair.generate().publicKey;
  const ix = verifyRiskIx(oracle, new Uint8Array([1, 2, 3]), 182);
  assert.ok(ix.programId.equals(RISK_VERIFIER));
  assert.equal(ix.keys.length, 1);
  assert.ok(ix.keys[0].pubkey.equals(oracle) && !ix.keys[0].isWritable);
  assert.deepEqual([...ix.data.subarray(0, 3)], [1, 2, 3]);
  assert.equal(ix.data.readBigUInt64LE(3), 182n);
});

test("verifier log and oracle grid are read back", () => {
  assert.deepEqual(parseVerified(["Program log: canary-zk: surface 182 bps verified for risk oracle slot 99"]), { scoreBps: 182, slot: 99n });
  assert.equal(parseVerified(["Program log: other"]), null);
  const o = { thresholdsBps: [200, 500, 1000], horizonsSecs: [900, 3600, 14400], oddsBps: [[1, 2, 3], [4, 5, 6], [7, 8, 9]], depthUnits: [9, 8, 7, 6, 5, 4, 3, 2, 1] } as unknown as RiskOracleV1;
  assert.deepEqual(zkInputs(o), { odds: [1, 2, 3, 4, 5, 6, 7, 8, 9], depth: [9, 8, 7, 6, 5, 4, 3, 2, 1] });
  assert.equal(zkInputs({ ...o, horizonsSecs: [900, 3600, 7200] }), null);
});
