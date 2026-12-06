import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { discriminator, setDemoPriceIx } from "./demo-feed.ts";
import { PROGRAM_IDS } from "../../client/ids.ts";

test("set_demo_price encodes discriminator, bool and i64 LE", () => {
  const feed = Keypair.generate().publicKey, admin = Keypair.generate().publicKey;
  const ix = setDemoPriceIx(feed, admin, true, 139_500_000_000n);
  assert.ok(ix.programId.equals(PROGRAM_IDS.oracleAggregator));
  assert.equal(ix.data.length, 17);
  assert.deepEqual(ix.data.subarray(0, 8), discriminator("set_demo_price"));
  assert.equal(ix.data[8], 1);
  assert.equal(ix.data.readBigInt64LE(9), 139_500_000_000n);
  assert.deepEqual(ix.keys.map((k) => [k.isSigner, k.isWritable]), [[false, true], [true, false]]);
});

test("discriminator matches a known Anchor instruction", () => {
  // sha256("global:initialize")[0..8], the well-known Anchor value.
  assert.deepEqual([...discriminator("initialize")], [175, 175, 109, 31, 13, 152, 155, 237]);
});
