import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { base58, decodeExchange, decodeSolvencyRoot, decodeReceipt, receiptsFromLogs, verdict, coverage, DISC, EXCHANGE, SOLVENCY_ROOT, PERP_ENGINE, parseVerified } from "./chain.ts";
import { exchangeAddress, PERP_ENGINE as PE } from "./desert.ts";

test("fixed addresses are the program's PDAs", () => {
  assert.equal(PERP_ENGINE, PE.toBase58());
  assert.equal(EXCHANGE, exchangeAddress().toBase58());
  const [solvency] = PublicKey.findProgramAddressSync([Buffer.from("solvency"), exchangeAddress().toBuffer()], PE);
  assert.equal(SOLVENCY_ROOT, solvency.toBase58());
});

test("base58 matches web3.js", () => {
  for (const k of [PE, PublicKey.default, new PublicKey(new Uint8Array(32).fill(255))]) assert.equal(base58(k.toBytes()), k.toBase58());
});

const w128 = (b: Buffer, o: number, v: bigint) => { const x = BigInt.asUintN(128, v); b.writeBigUInt64LE(x & ((1n << 64n) - 1n), o); b.writeBigUInt64LE(x >> 64n, o + 8); };

test("exchange decoder reads the Desert Mode fields", () => {
  const b = Buffer.alloc(320);
  Buffer.from(DISC.exchange).copy(b);
  w128(b, 216, 7n);
  b[241] = 1;
  b.writeBigUInt64LE(900n, 242);
  b.writeBigUInt64LE(800n, 258);
  b.writeBigUInt64LE(100n, 266);
  const e = decodeExchange(b)!;
  assert.equal(e.desert, true);
  assert.equal(e.adlDeficit, 7n);
  assert.equal(e.desertSlot, 900n);
  assert.equal(e.lastCrankSlot, 800n);
  assert.equal(decodeExchange(Buffer.alloc(320)), null, "wrong discriminator");
});

test("solvency root decoder and coverage", () => {
  const b = Buffer.alloc(213);
  Buffer.from(DISC.solvencyRoot).copy(b);
  b.fill(0xab, 40, 72);
  b.writeUInt32LE(12, 72);
  w128(b, 76, 1_000_000n);
  b.writeBigUInt64LE(1_250_000n, 92);
  b.writeBigInt64LE(1_700_000_000n, 164);
  const r = decodeSolvencyRoot(b)!;
  assert.equal(r.root, "ab".repeat(32));
  assert.equal(r.nAccounts, 12);
  assert.equal(coverage(r), 1.25);
  assert.equal(r.postedTs, 1_700_000_000);
});

test("receipt is read from the transaction logs", () => {
  const body = Buffer.alloc(249);
  PE.toBuffer().copy(body, 32); // owner
  body.writeBigUInt64LE(55n, 96);
  w128(body, 112, 100n * 10n ** 12n);
  w128(body, 128, 101n * 10n ** 12n);
  body.writeUInt32LE(99, 160);
  w128(body, 164, -5n);
  body.writeBigUInt64LE(9_000n, 196);
  body.writeBigUInt64LE(9_500n, 236);
  body[244] = 1; body[245] = 1; body[246] = 1; body[247] = 2; body[248] = 2;
  const data = Buffer.concat([Buffer.from(DISC.liquidationReceipt), body]).toString("base64");
  const [r] = receiptsFromLogs(["Program log: Instruction: Liquidate", `Program data: ${data}`, "Program data: AAAA"], "SIG");
  assert.equal(r.sig, "SIG");
  assert.equal(r.owner, PE.toBase58());
  assert.equal(r.slot, 55n);
  assert.equal(r.equityAtTrading, -5n);
  assert.equal(r.marginRatioReferenceBps, 9_500n);
  assert.equal(r.confirmations, 2);
  assert.equal(verdict(r), "Liquidated only because it was unhealthy at both prices.");
  assert.equal(decodeReceipt(Buffer.alloc(300)), null);
});

test("proof logs from the verifier are read back", () => {
  assert.deepEqual(parseVerified(["Program log: x", "Program log: canary-zk: surface 182 bps verified for risk oracle slot 530461964"]), { scoreBps: 182, slot: "530461964" });
  assert.equal(parseVerified(["Program log: Instruction: Liquidate"]), null);
});
