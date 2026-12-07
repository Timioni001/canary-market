/**
 * Desert Mode (U1) without a keeper, an indexer or this project's frontend.
 * Every instruction here is permissionless or signed by the user alone, and
 * is built from raw bytes so it runs anywhere @solana/web3.js runs: the
 * `npm run desert-exit` CLI, the app's Exit flow, or a user's own script.
 *
 *   1. trigger_desert_mode   anyone, once keepers are silent for desert_after_slots
 *   2. settle_market_desert  anyone, once per market: reference TWAP settlement price
 *   3. desert_exit           the trader: close every position and withdraw everything
 *   4. desert_withdraw       an LP: withdraw a tranche, senior first
 *
 * This file is copied byte for byte to app/lib/desert.ts (a test checks).
 */
import { Buffer } from "buffer";
import { PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";

export const PERP_ENGINE = new PublicKey("4wPL4GWm4nXnivfZYpVKxQ4Rcwh362C7AygDs5cAB3ph");
export const PROTECTION = new PublicKey("934xZ1NLcTbxxqAaKDcK5Z69v4Myg8wgVw5C7BN6JEse");
export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

/** sha256("global:<name>")[..8], checked in desert.test.ts. */
export const IX = {
  triggerDesertMode: [64, 191, 11, 147, 11, 136, 214, 53],
  settleMarketDesert: [167, 254, 32, 4, 1, 66, 16, 124],
  desertExit: [245, 185, 59, 117, 154, 250, 64, 16],
  desertWithdraw: [83, 129, 206, 229, 167, 143, 169, 96],
} as const;

const enc = (s: string) => new TextEncoder().encode(s);
const pda = (seeds: Uint8Array[], program: PublicKey) => PublicKey.findProgramAddressSync(seeds, program)[0];
const u16le = (v: number) => new Uint8Array([v & 0xff, v >> 8]);
const w = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const r = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });

export const exchangeAddress = () => pda([enc("exchange")], PERP_ENGINE);
export const marketAddress = (index: number) => pda([enc("market"), u16le(index)], PERP_ENGINE);
export const marginAddress = (exchange: PublicKey, owner: PublicKey) => pda([enc("margin"), exchange.toBytes(), owner.toBytes()], PERP_ENGINE);
export const lpAddress = (vault: PublicKey, owner: PublicKey) => pda([enc("lp"), vault.toBytes(), owner.toBytes()], PROTECTION);
export const ataAddress = (owner: PublicKey, mint: PublicKey) => pda([owner.toBytes(), TOKEN_PROGRAM.toBytes(), mint.toBytes()], ATA_PROGRAM);

const view = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const key = (d: Uint8Array, o: number) => new PublicKey(d.subarray(o, o + 32));
const signed128 = (d: Uint8Array, o: number) => BigInt.asIntN(128, (view(d).getBigUint64(o + 8, true) << 64n) | view(d).getBigUint64(o, true));

export interface ExchangeView {
  collateralMint: PublicKey; vault: PublicKey; insurance: bigint; adlDeficit: bigint; nMarkets: number;
  desert: boolean; desertSlot: bigint; desertTs: bigint; lastCrankSlot: bigint; desertAfterSlots: bigint;
}

/** Borsh layout of perp_engine::Exchange after the 8-byte discriminator (pinned by the Rust layout test). */
export function decodeExchange(d: Uint8Array): ExchangeView {
  const v = view(d);
  return {
    collateralMint: key(d, 40), vault: key(d, 72), insurance: signed128(d, 168), adlDeficit: signed128(d, 216), nMarkets: v.getUint16(232, true),
    desert: d[241] === 1, desertSlot: v.getBigUint64(242, true), desertTs: v.getBigInt64(250, true),
    lastCrankSlot: v.getBigUint64(258, true), desertAfterSlots: v.getBigUint64(266, true),
  };
}

/** Slots left before anyone may trigger Desert Mode (0 when it is due, null when disabled or already on). */
export function slotsUntilDesert(e: ExchangeView, nowSlot: bigint): bigint | null {
  if (e.desert || e.desertAfterSlots === 0n) return null;
  const due = e.lastCrankSlot + e.desertAfterSlots + 1n;
  return nowSlot >= due ? 0n : due - nowSlot;
}

export interface MarketView { feed: PublicKey; eventQueue: PublicKey; index: number; mark: bigint; settlePrice: bigint }
/** Borsh layout of perp_engine::PerpMarket (offsets pinned by the Rust layout test). Prices are Fp (1e12). */
export const decodeMarket = (d: Uint8Array): MarketView => ({
  feed: key(d, 40), eventQueue: key(d, 136), index: view(d).getUint16(168, true), mark: signed128(d, 278), settlePrice: signed128(d, 423),
});

export const triggerDesertIx = (exchange = exchangeAddress()) =>
  new TransactionInstruction({ programId: PERP_ENGINE, keys: [w(exchange)], data: Buffer.from(IX.triggerDesertMode) });

export const settleMarketDesertIx = (market: PublicKey, feed: PublicKey, exchange = exchangeAddress()) =>
  new TransactionInstruction({ programId: PERP_ENGINE, keys: [r(exchange), w(market), r(feed)], data: Buffer.from(IX.settleMarketDesert) });

/** Creates the owner's collateral token account if it is missing (idempotent). */
export function createAtaIdempotentIx(payer: PublicKey, owner: PublicKey, mint: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: ATA_PROGRAM,
    keys: [{ pubkey: payer, isSigner: true, isWritable: true }, w(ataAddress(owner, mint)), r(owner), r(mint), r(SystemProgram.programId), r(TOKEN_PROGRAM)],
    data: Buffer.from([1]),
  });
}

/**
 * Close every position at its settlement price and withdraw the whole
 * balance. `markets` lists every market of the exchange (markets the account
 * is not in are skipped on chain).
 */
export function desertExitIx(o: { owner: PublicKey; exchange: ExchangeView; markets: { market: PublicKey; eventQueue: PublicKey }[]; exchangeKey?: PublicKey }): TransactionInstruction {
  const exchange = o.exchangeKey ?? exchangeAddress();
  return new TransactionInstruction({
    programId: PERP_ENGINE,
    keys: [
      w(exchange), w(o.exchange.vault), w(marginAddress(exchange, o.owner)), w(ataAddress(o.owner, o.exchange.collateralMint)),
      { pubkey: o.owner, isSigner: true, isWritable: false }, r(TOKEN_PROGRAM),
      ...o.markets.flatMap((m) => [w(m.market), r(m.eventQueue)]),
    ],
    data: Buffer.from(IX.desertExit),
  });
}

/** An LP's tranche withdrawal in Desert Mode (0 senior, 1 junior). */
export function desertWithdrawIx(o: { owner: PublicKey; vault: PublicKey; vaultToken: PublicKey; mint: PublicKey; tranche: 0 | 1; shares: bigint; exchange?: PublicKey }): TransactionInstruction {
  const data = new Uint8Array(8 + 1 + 16);
  data.set(IX.desertWithdraw, 0);
  data[8] = o.tranche;
  let x = BigInt.asUintN(128, o.shares);
  for (let i = 0; i < 16; i++) { data[9 + i] = Number(x & 0xffn); x >>= 8n; }
  return new TransactionInstruction({
    programId: PROTECTION,
    keys: [
      w(o.vault), w(o.vaultToken), r(o.exchange ?? exchangeAddress()), w(lpAddress(o.vault, o.owner)), w(ataAddress(o.owner, o.mint)),
      { pubkey: o.owner, isSigner: true, isWritable: false }, r(TOKEN_PROGRAM),
    ],
    data: Buffer.from(data),
  });
}

/** LP shares held per tranche (Borsh LpPosition: owner, vault, senior, junior). */
export const decodeLp = (d: Uint8Array) => ({ owner: key(d, 8), vault: key(d, 40), seniorShares: signed128(d, 72), juniorShares: signed128(d, 88) });
