import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { Idl } from "../client/anchor.ts";
import { parsers, rowsFromLogs, rowsFromWebhook } from "./logs.ts";

// A minimal IDL with the perp engine's Fill event, in the Anchor 1.x format.
const programId = new PublicKey("9wJukMuMTPekLpkk8hEaLByJgUceY1NxWHeuBjFpmAgm");
const disc = [...createHash("sha256").update("event:Fill").digest().subarray(0, 8)];
const idl = {
  address: programId.toBase58(),
  metadata: { name: "perp_engine", version: "0.1.0", spec: "0.1.0" },
  instructions: [],
  events: [{ name: "Fill", discriminator: disc }],
  types: [{
    name: "Fill",
    type: { kind: "struct", fields: [
      { name: "market", type: "pubkey" }, { name: "maker", type: "pubkey" }, { name: "taker", type: "pubkey" },
      { name: "price", type: "u64" }, { name: "size", type: "u64" }, { name: "taker_side", type: "u8" },
    ] },
  }],
} as unknown as Idl;

function fillLog(market: PublicKey, price: bigint, size: bigint): string[] {
  const b = Buffer.alloc(8 + 96 + 17);
  Buffer.from(disc).copy(b, 0);
  market.toBuffer().copy(b, 8); market.toBuffer().copy(b, 40); market.toBuffer().copy(b, 72);
  b.writeBigUInt64LE(price, 104); b.writeBigUInt64LE(size, 112); b[120] = 1;
  return [`Program ${programId.toBase58()} invoke [1]`, "Program log: Instruction: PlaceOrder", `Program data: ${b.toString("base64")}`, `Program ${programId.toBase58()} consumed 5000 of 200000 compute units`, `Program ${programId.toBase58()} success`];
}

test("decodes Anchor events from logs into rows", () => {
  const ps = parsers([{ name: "perp_engine", programId, idl }]);
  const m = Keypair.generate().publicKey;
  const r = rowsFromLogs(ps, fillLog(m, 1_500n, 3n), "SIG", 42, 1_700_000_000);
  assert.deepEqual(r.map((x) => x.table), ["events", "fills"]);
  assert.equal(r[1].values.market, m.toBase58());
  assert.equal(r[1].values.price, "1500");
  assert.equal(r[1].values.taker_side, 1);
  assert.equal((r[1].values.ts as Date).toISOString(), "2023-11-14T22:13:20.000Z");
});

test("webhook payload: failed transactions skipped", () => {
  const ps = parsers([{ name: "perp_engine", programId, idl }]);
  const m = Keypair.generate().publicKey;
  const tx = (err: unknown) => ({ slot: 5, blockTime: 1, meta: { err, logMessages: fillLog(m, 1n, 1n) }, transaction: { signatures: ["S"] } });
  assert.equal(rowsFromWebhook(ps, [tx(null), tx({ InstructionError: [0, "Custom"] })]).length, 2);
  assert.throws(() => rowsFromWebhook(ps, {}));
});
