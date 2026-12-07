import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { solvencyLeaves } from "./solvency.ts";
import { buildTree, proof, verify, sortLeaves, LEAF_VAULT } from "../client/merkle.ts";

const k = () => Keypair.generate().publicKey.toBase58();
const FP = 1_000_000_000_000n;

test("margin equity and LP value become leaves; liabilities count positive margin equity", async () => {
  const vault = k();
  const margins = [
    { account: k(), owner: k(), equityFp: 1_500n * FP },
    { account: k(), owner: k(), equityFp: -20n * FP }, // bankrupt: stays negative, owes nothing
  ];
  const vaults = [{ key: vault, seniorValue: 900n * FP, juniorValue: 300n * FP, seniorShares: 900n, juniorShares: 100n }];
  const lps = [
    { account: k(), owner: k(), vault, seniorShares: 450n, juniorShares: 50n },
    { account: k(), owner: k(), vault: k(), seniorShares: 1n, juniorShares: 0n }, // unknown vault: skipped
  ];
  const { leaves, marginLiabilities } = solvencyLeaves(margins, vaults, lps);
  assert.equal(leaves.length, 3);
  assert.equal(marginLiabilities, 1_500_000_000n);
  const lp = leaves.find((l) => l.kind === LEAF_VAULT)!;
  assert.equal(lp.amount, 600_000_000n, "half of each tranche");
  const t = await buildTree(leaves);
  const sorted = sortLeaves(leaves);
  const i = sorted.findIndex((l) => l.account === lp.account);
  assert.ok(await verify(sorted[i], await proof(leaves, i), t.root));
});
