import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { buildTree, proof, verify, leafHash, toHex, sortLeaves, LEAF_MARGIN, LEAF_VAULT, type Leaf } from "./merkle.ts";

const key = () => Keypair.generate().publicKey.toBase58();
const leaves = (n: number): Leaf[] => Array.from({ length: n }, (_, i) => ({ kind: i % 3 === 0 ? LEAF_VAULT : LEAF_MARGIN, account: key(), owner: key(), amount: BigInt(i * 1_000_000 - 2_000_000) }));

test("leaf hash matches the documented byte layout", async () => {
  const l: Leaf = { kind: LEAF_MARGIN, account: key(), owner: key(), amount: -5n };
  const { PublicKey } = await import("@solana/web3.js");
  const amt = Buffer.alloc(16, 0xff); amt[0] = 0xfb; // -5 as i128 LE
  const want = createHash("sha256").update(Buffer.concat([Buffer.from([0, 0]), new PublicKey(l.account).toBuffer(), new PublicKey(l.owner).toBuffer(), amt])).digest("hex");
  assert.equal(toHex(await leafHash(l)), want);
});

test("every leaf proves into the root, for odd and even sizes", async () => {
  for (const n of [1, 2, 3, 5, 8, 13]) {
    const ls = leaves(n);
    const t = await buildTree(ls);
    const sorted = sortLeaves(ls);
    for (let i = 0; i < n; i++) assert.ok(await verify(sorted[i], await proof(ls, i), t.root), `n=${n} i=${i}`);
    assert.equal(t.liabilities, ls.reduce((a, l) => a + (l.amount > 0n ? l.amount : 0n), 0n));
  }
});

test("a changed balance or a foreign leaf fails verification", async () => {
  const ls = leaves(6);
  const t = await buildTree(ls);
  const sorted = sortLeaves(ls);
  const p = await proof(ls, 2);
  assert.equal(await verify({ ...sorted[2], amount: sorted[2].amount + 1n }, p, t.root), false);
  assert.equal(await verify({ ...sorted[2], owner: key() }, p, t.root), false);
  assert.equal(await verify(sorted[3], p, t.root), false);
  // Order of input does not change the root.
  assert.equal((await buildTree([...ls].reverse())).root, t.root);
});

test("empty tree has a zero root", async () => {
  const t = await buildTree([]);
  assert.equal(t.root, "0".repeat(64));
  assert.equal(t.liabilities, 0n);
});

test("the app copy is identical", () => {
  assert.equal(readFileSync(new URL("../app/lib/merkle.ts", import.meta.url), "utf8"), readFileSync(new URL("./merkle.ts", import.meta.url), "utf8"));
});
