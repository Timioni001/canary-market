/**
 * Proof of Risk (U12): prove the latest Canary Score surface term of the
 * devnet market and verify the proof on chain.
 *
 *   npm run prove-risk
 *
 * Reads the market's risk oracle, computes the surface score with the
 * circuit's integer formula, makes a Groth16 proof with Noir and Sunspot
 * (zk/risk_score), then sends it to the risk_verifier program, which
 * rebuilds the public inputs from the same oracle account. Prints the
 * transaction and the compute units it used.
 *
 * Env: RPC_URL, KEYPAIR, NARGO and SUNSPOT (binaries; default from PATH),
 * DRY_RUN=1 to prove without sending.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { readRiskOracle } from "../client/risk-oracle.ts";
import { riskOraclePda } from "../client/pda.ts";
import { parseVerified, proverToml, surfaceBps, verifyRiskIx, zkInputs } from "../client/zk.ts";

const root = resolve(import.meta.dirname, "..");
const circuit = resolve(root, "zk/risk_score");
const log = (msg: string, o: Record<string, unknown> = {}) => console.log(JSON.stringify({ msg, ...o }));

async function main() {
  const rpc = process.env.RPC_URL ?? "https://api.devnet.solana.com";
  const c = new Connection(rpc, "confirmed");
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.KEYPAIR ?? `${process.env.HOME}/.config/solana/id.json`, "utf8"))));
  const cfg = JSON.parse(readFileSync(resolve(root, ".canary/devnet.json"), "utf8"));
  const oracleKey = riskOraclePda(new PublicKey(cfg.risk));
  const info = await c.getAccountInfo(oracleKey);
  if (!info) throw new Error("risk oracle not found: run npm run setup and the keeper first");
  const oracle = readRiskOracle(info.owner, info.data as Buffer);
  const inputs = zkInputs(oracle);
  if (!inputs) throw new Error("the market's grid is not the circuit's 3 x 3 grid");
  const score = surfaceBps(inputs.odds, inputs.depth);
  log("oracle read", { oracle: oracleKey.toBase58(), slot: oracle.slot.toString(), odds: inputs.odds, depth: inputs.depth, surfaceBps: score });

  const nargo = process.env.NARGO ?? "nargo", sunspot = process.env.SUNSPOT ?? "sunspot";
  writeFileSync(resolve(circuit, "Live.toml"), proverToml(inputs.odds, inputs.depth));
  const run = (bin: string, args: string[]) => execFileSync(bin, args, { cwd: circuit, stdio: ["ignore", "pipe", "inherit"] }).toString();
  const out = run(nargo, ["execute", "-p", "Live", "live"]);
  const printed = /Circuit output: (\d+)/.exec(out)?.[1];
  if (Number(printed) !== score) throw new Error(`circuit says ${printed}, formula says ${score}`);
  if (!existsSync(resolve(circuit, "target/risk_score.ccs"))) run(sunspot, ["compile", "target/risk_score.json"]);
  const t0 = Date.now();
  run(sunspot, ["prove", "target/risk_score.json", "target/live.gz", "target/risk_score.ccs", "keys/risk_score.pk"]);
  const proof = readFileSync(resolve(circuit, "target/risk_score.proof"));
  log("proof made", { bytes: proof.length, ms: Date.now() - t0 });
  if (process.env.DRY_RUN === "1") return;

  const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({
    payerKey: payer.publicKey, recentBlockhash: blockhash,
    instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), verifyRiskIx(oracleKey, proof, score)],
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  tx.sign([payer]);
  const sig = await c.sendTransaction(tx);
  const res = await c.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`verify ${sig} failed: ${JSON.stringify(res.value.err)}`);
  const got = await c.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  const verified = parseVerified(got?.meta?.logMessages ?? []);
  log("verified on chain", { sig, computeUnits: got?.meta?.computeUnitsConsumed, verified: verified && { scoreBps: verified.scoreBps, slot: verified.slot.toString() }, explorer: `https://explorer.solana.com/tx/${sig}?cluster=devnet` });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
