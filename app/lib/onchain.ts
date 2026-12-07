/**
 * Real devnet trades from a connected wallet: open a margin account, deposit
 * test USDC and send an immediate-or-cancel order. Instructions are built from
 * raw bytes like lib/desert.ts, so the app does not ship Anchor or the IDLs.
 * Discriminators and layouts are checked in onchain.test.ts.
 */
import { Buffer } from "buffer";
import { PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
import { PERP_ENGINE, TOKEN_PROGRAM, ataAddress, createAtaIdempotentIx, decodeExchange, exchangeAddress, marginAddress, type ExchangeView } from "./desert.ts";
import { getAccounts } from "./rpc.ts";

/** sha256("global:<name>")[..8]. */
export const TRADE_IX = {
  createMarginAccount: [98, 114, 213, 184, 129, 89, 90, 185],
  deposit: [242, 35, 198, 137, 82, 225, 242, 182],
  placeOrder: [51, 194, 155, 175, 109, 130, 96, 106],
} as const;

const RAW = 1e12;
const MAX_SLOTS = 8;
const SLOT_BYTES = 83;

const dv = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const i128 = (d: Uint8Array, o: number) => BigInt.asIntN(128, (dv(d).getBigUint64(o + 8, true) << 64n) | dv(d).getBigUint64(o, true));
const key = (d: Uint8Array, o: number) => new PublicKey(d.subarray(o, o + 32));
const w = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: true });
const r = (pubkey: PublicKey): AccountMeta => ({ pubkey, isSigner: false, isWritable: false });

export interface PerpMarketView {
  feed: PublicKey; riskMarket: PublicKey; book: PublicKey; eventQueue: PublicKey;
  index: number; tickSize: number; lotSize: number; imWeight: number; mark: number;
}

/** Borsh layout of perp_engine::PerpMarket after the discriminator and exchange key. */
export function decodePerpMarket(d: Uint8Array): PerpMarketView {
  return {
    feed: key(d, 40), riskMarket: key(d, 72), book: key(d, 104), eventQueue: key(d, 136),
    index: dv(d).getUint16(168, true),
    tickSize: Number(i128(d, 170)) / RAW, lotSize: Number(i128(d, 186)) / RAW,
    imWeight: Number(i128(d, 202)) / RAW, mark: Number(i128(d, 278)) / RAW,
  };
}

export interface MarginSlot { market: number; base: number; quote: number }
export interface MarginView { owner: PublicKey; collateral: number; slots: MarginSlot[] }

/** Borsh layout of perp_engine::MarginAccount: owner, exchange, collateral, then 8 slots of 83 bytes. */
export function decodeMargin(d: Uint8Array): MarginView {
  const slots: MarginSlot[] = [];
  for (let k = 0; k < MAX_SLOTS; k++) {
    const o = 88 + k * SLOT_BYTES;
    if (d[o + 2] !== 1) continue;
    slots.push({ market: dv(d).getUint16(o, true), base: Number(i128(d, o + 3)) / RAW, quote: Number(i128(d, o + 19)) / RAW });
  }
  return { owner: key(d, 8), collateral: Number(i128(d, 72)) / RAW, slots };
}

const u64le = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };

export const createMarginAccountIx = (owner: PublicKey, exchange = exchangeAddress()) =>
  new TransactionInstruction({
    programId: PERP_ENGINE,
    keys: [r(exchange), w(marginAddress(exchange, owner)), { pubkey: owner, isSigner: true, isWritable: true }, r(SystemProgram.programId)],
    data: Buffer.from(TRADE_IX.createMarginAccount),
  });

/** `amount` in token base units (6 decimals). */
export const depositIx = (owner: PublicKey, ex: ExchangeView, amount: bigint, exchange = exchangeAddress()) =>
  new TransactionInstruction({
    programId: PERP_ENGINE,
    keys: [w(exchange), w(ex.vault), w(marginAddress(exchange, owner)), w(ataAddress(owner, ex.collateralMint)), { pubkey: owner, isSigner: true, isWritable: false }, r(TOKEN_PROGRAM)],
    data: Buffer.concat([Buffer.from(TRADE_IX.deposit), u64le(amount)]),
  });

export interface PlaceArgs { side: 0 | 1; orderType: 0 | 1 | 2 | 3; priceTicks: bigint; sizeLots: bigint; clientId?: bigint; reduceOnly?: boolean }

/** `others` are (market, feed, risk) for every other market the account holds. */
export function placeOrderIx(o: { owner: PublicKey; ex: ExchangeView; market: PublicKey; m: PerpMarketView; args: PlaceArgs; others: PublicKey[][]; exchange?: PublicKey }): TransactionInstruction {
  const exchange = o.exchange ?? exchangeAddress();
  const a = o.args;
  const data = Buffer.concat([
    Buffer.from(TRADE_IX.placeOrder), Buffer.from([a.side, a.orderType]), u64le(a.priceTicks), u64le(a.sizeLots), u64le(a.clientId ?? 0n), Buffer.from([a.reduceOnly ? 1 : 0]),
  ]);
  return new TransactionInstruction({
    programId: PERP_ENGINE,
    keys: [
      w(exchange), r(o.ex.vault), w(o.market), r(o.m.feed), r(o.m.riskMarket), w(o.m.book), w(o.m.eventQueue),
      w(marginAddress(exchange, o.owner)), { pubkey: o.owner, isSigner: true, isWritable: false },
      ...o.others.flat().map(r),
    ],
    data,
  });
}

export interface OpenPlan { ixs: TransactionInstruction[]; deposit: number; lots: bigint; price: number }

/**
 * Everything needed to open `notional` USD at `leverage` on one market with
 * an immediate-or-cancel order that may fill up to `slippage` from the mark.
 * Deposits only the margin the account is missing, plus `headroom` (10% by default).
 */
export async function planOpen(o: { owner: PublicKey; market: PublicKey; side: "long" | "short"; notional: number; leverage: number; slippage?: number; headroom?: number }): Promise<OpenPlan> {
  const exchange = exchangeAddress();
  const margin = marginAddress(exchange, o.owner);
  const [exA, mA, marginA] = await getAccounts([exchange.toBase58(), o.market.toBase58(), margin.toBase58()]);
  if (!exA || !mA) throw new Error("The devnet exchange could not be read.");
  const ex = decodeExchange(exA.data);
  if (ex.desert) throw new Error("Desert Mode is on: new positions are closed.");
  const m = decodePerpMarket(mA.data);
  if (!(m.mark > 0)) throw new Error("This market has no mark price yet.");
  const acct = marginA ? decodeMargin(marginA.data) : null;

  const lots = BigInt(Math.floor(o.notional / m.mark / m.lotSize));
  if (lots <= 0n) throw new Error("The size is below one lot.");
  const slip = o.slippage ?? 0.02;
  const price = o.side === "long" ? m.mark * (1 + slip) : m.mark * (1 - slip);
  const ticks = BigInt(Math.max(1, Math.round(price / m.tickSize)));

  // Margin for this order at the market's initial weight or the chosen leverage, whichever is stricter.
  const need = o.notional * Math.max(1 / o.leverage, m.imWeight) * (1 + (o.headroom ?? 0.1));
  const free = acct?.collateral ?? 0;
  const deposit = Math.max(0, Math.ceil(need - free));

  const ixs: TransactionInstruction[] = [];
  if (!acct) ixs.push(createMarginAccountIx(o.owner, exchange));
  if (deposit > 0) {
    const ata = ataAddress(o.owner, ex.collateralMint);
    const [ataA] = await getAccounts([ata.toBase58()]);
    const have = ataA ? Number(dv(ataA.data).getBigUint64(64, true)) / 1e6 : 0;
    if (have < deposit) throw new Error(`You need ${deposit.toLocaleString("en-US")} test USDC in your wallet and have ${have.toLocaleString("en-US")}. Get test funds first.`);
    ixs.push(createAtaIdempotentIx(o.owner, o.owner, ex.collateralMint));
    ixs.push(depositIx(o.owner, ex, BigInt(deposit) * 1_000_000n, exchange));
  }

  // The other markets this account holds, as (market, feed, risk) triples.
  const held = (acct?.slots ?? []).filter((s) => s.market !== m.index);
  const others: PublicKey[][] = [];
  if (held.length) {
    const keys = held.map((s) => PublicKey.findProgramAddressSync([Buffer.from("market"), Buffer.from([s.market & 0xff, s.market >> 8])], PERP_ENGINE)[0]);
    const infos = await getAccounts(keys.map((k) => k.toBase58()));
    infos.forEach((a, i) => { if (a) { const v = decodePerpMarket(a.data); others.push([keys[i], v.feed, v.riskMarket]); } });
  }
  ixs.push(placeOrderIx({ owner: o.owner, ex, market: o.market, m, args: { side: o.side === "long" ? 0 : 1, orderType: 3, priceTicks: ticks, sizeLots: lots }, others, exchange }));
  return { ixs, deposit, lots, price: m.mark };
}

/** The wallet's on-chain margin account, or null if it has none. */
export async function readMargin(owner: PublicKey): Promise<MarginView | null> {
  const [a] = await getAccounts([marginAddress(exchangeAddress(), owner).toBase58()]);
  return a ? decodeMargin(a.data) : null;
}

