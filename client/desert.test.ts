import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { IX, decodeExchange, slotsUntilDesert, desertExitIx, desertWithdrawIx, ataAddress, exchangeAddress, marginAddress, marketAddress } from "./desert.ts";
import * as pda from "./pda.ts";

test("instruction discriminators are sha256(global:name)", () => {
  const d = (n: string) => [...createHash("sha256").update(`global:${n}`).digest().subarray(0, 8)];
  assert.deepEqual([...IX.triggerDesertMode], d("trigger_desert_mode"));
  assert.deepEqual([...IX.settleMarketDesert], d("settle_market_desert"));
  assert.deepEqual([...IX.desertExit], d("desert_exit"));
  assert.deepEqual([...IX.desertWithdraw], d("desert_withdraw"));
});

test("addresses match the client PDAs and the SPL token ATA", () => {
  const owner = Keypair.generate().publicKey, mint = Keypair.generate().publicKey;
  assert.ok(exchangeAddress().equals(pda.exchangePda()));
  assert.ok(marketAddress(3).equals(pda.perpMarketPda(3)));
  assert.ok(marginAddress(exchangeAddress(), owner).equals(pda.marginPda(pda.exchangePda(), owner)));
  assert.ok(ataAddress(owner, mint).equals(getAssociatedTokenAddressSync(mint, owner)));
});

function exchangeBytes(o: { desert: number; lastCrank: bigint; after: bigint; nMarkets: number }) {
  const b = Buffer.alloc(320);
  Keypair.generate().publicKey.toBuffer().copy(b, 40);
  b.writeBigInt64LE(-5n, 168); b.writeBigInt64LE(-1n, 176); // insurance = -5 as i128
  b.writeUInt16LE(o.nMarkets, 232);
  b[241] = o.desert;
  b.writeBigUInt64LE(o.lastCrank, 258);
  b.writeBigUInt64LE(o.after, 266);
  return b;
}

test("exchange decoder and the Desert Mode countdown", () => {
  const e = decodeExchange(exchangeBytes({ desert: 0, lastCrank: 1_000n, after: 500n, nMarkets: 2 }));
  assert.equal(e.nMarkets, 2);
  assert.equal(e.insurance, -5n);
  assert.equal(slotsUntilDesert(e, 1_200n), 301n);
  assert.equal(slotsUntilDesert(e, 1_501n), 0n, "due once the gap passes the limit, as engine::desert_due");
  assert.equal(slotsUntilDesert({ ...e, desert: true }, 9_999n), null);
  assert.equal(slotsUntilDesert({ ...e, desertAfterSlots: 0n }, 9_999n), null);
});

test("desert_exit accounts: owner signs alone, markets in pairs", () => {
  const owner = Keypair.generate().publicKey;
  const e = decodeExchange(exchangeBytes({ desert: 1, lastCrank: 0n, after: 1n, nMarkets: 1 }));
  const q = Keypair.generate().publicKey;
  const ix = desertExitIx({ owner, exchange: e, markets: [{ market: marketAddress(0), eventQueue: q }] });
  assert.equal(ix.keys.length, 8);
  assert.deepEqual(ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58()), [owner.toBase58()]);
  assert.ok(ix.keys[6].pubkey.equals(marketAddress(0)) && ix.keys[6].isWritable);
  assert.ok(ix.keys[7].pubkey.equals(q) && !ix.keys[7].isWritable);
  assert.deepEqual([...ix.data], [...IX.desertExit]);
});

test("desert_withdraw encodes tranche and i128 shares", () => {
  const ix = desertWithdrawIx({ owner: Keypair.generate().publicKey, vault: PublicKey.unique(), vaultToken: PublicKey.unique(), mint: PublicKey.unique(), tranche: 1, shares: 300n });
  assert.equal(ix.data.length, 25);
  assert.equal(ix.data[8], 1);
  assert.equal(ix.data.readBigUInt64LE(9), 300n);
});

test("the app copy is identical", () => {
  assert.equal(readFileSync(new URL("../app/lib/desert.ts", import.meta.url), "utf8"), readFileSync(new URL("./desert.ts", import.meta.url), "utf8"));
});
