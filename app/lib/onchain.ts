/**
 * Real devnet trades from a connected wallet: open a margin account, deposit
 * test USDC and send an immediate-or-cancel order. Instructions are built from
 * raw bytes like lib/desert.ts, so the app does not ship Anchor or the IDLs.
 * Discriminators and layouts are checked in onchain.test.ts.
 */
import { Buffer } from "buffer";
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionInstruction, type AccountMeta } from "@solana/web3.js";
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


// ---------------------------------------------------------------- Canary Shield

export const PROTECTION = new PublicKey("934xZ1NLcTbxxqAaKDcK5Z69v4Myg8wgVw5C7BN6JEse");
export const CANARY = new PublicKey("3Mqz3BsNzT4fNBkALBh9pXUc92bFiamWBzmgCWdsubPx");
export const SHIELD_IX = { executeHedge: [54, 71, 105, 233, 42, 151, 154, 110] } as const;

export interface PoolView { feed: PublicKey; collateralMint: PublicKey; yesMint: PublicKey; noMint: PublicKey; vault: PublicKey; thresholdBps: number; windowStart: number; windowEnd: number }

/** Borsh layout of canary::Pool after the discriminator. */
export function decodePool(d: Uint8Array): PoolView {
  return {
    feed: key(d, 8), collateralMint: key(d, 72), yesMint: key(d, 104), noMint: key(d, 136), vault: key(d, 168),
    thresholdBps: dv(d).getUint32(200, true), windowStart: Number(dv(d).getBigInt64(205, true)), windowEnd: Number(dv(d).getBigInt64(213, true)),
  };
}

const u32le = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
const vecU64 = (xs: bigint[]) => Buffer.concat([u32le(xs.length), ...xs.map(u64le)]);

export function executeHedgeIx(o: { owner: PublicKey; market: PublicKey; collateralMint: PublicKey; legs: { pool: PublicKey; p: PoolView }[]; alphaBps: number; worstDriftBps: number; shares: bigint[]; maxCosts: bigint[] }): TransactionInstruction {
  const exchange = exchangeAddress();
  const data = Buffer.concat([
    Buffer.from(SHIELD_IX.executeHedge), u32le(o.alphaBps), u32le(o.worstDriftBps), vecU64(o.shares), vecU64(o.maxCosts), u64le(o.maxCosts.reduce((a, b) => a + b, 0n)),
  ]);
  return new TransactionInstruction({
    programId: PROTECTION,
    keys: [
      r(o.market), r(marginAddress(exchange, o.owner)), r(o.owner), w(ataAddress(o.owner, o.collateralMint)),
      { pubkey: o.owner, isSigner: true, isWritable: false }, r(CANARY), r(TOKEN_PROGRAM),
      ...o.legs.flatMap((l) => [l.pool, l.p.vault, l.p.yesMint, l.p.noMint, ataAddress(o.owner, l.p.yesMint), ataAddress(o.owner, l.p.noMint)].map(w)),
    ],
    data,
  });
}

export interface ShieldPlan { ixs: TransactionInstruction[]; cost: number; maxPayout: number; side: "long" | "short"; size: number }

/**
 * Canary Shield for the wallet's real position in one market: the cheapest
 * YES basket over one horizon's pools that covers `alpha` of the loss curve,
 * sized with the optimizer the protection program re-checks on chain.
 * `legs` are that horizon's pools with their live YES prices.
 */
export async function planShield(o: { owner: PublicKey; market: PublicKey; legs: { pool: PublicKey; priceYes: number }[]; alpha?: number; slippage?: number }): Promise<ShieldPlan> {
  const { optimizeHedge, perpLossCurve } = await import("./math.ts");
  const exchange = exchangeAddress();
  const legsSorted = [...o.legs];
  const infos = await getAccounts([o.market.toBase58(), marginAddress(exchange, o.owner).toBase58(), ...legsSorted.map((l) => l.pool.toBase58())]);
  const [mA, marginA, ...poolAs] = infos;
  if (!mA) throw new Error("The devnet market could not be read.");
  if (!marginA) throw new Error("Open a devnet position first.");
  const mk = decodePerpMarket(mA.data);
  const mmWeight = Number(i128(mA.data, 218)) / RAW;
  const acct = decodeMargin(marginA.data);
  const slot = acct.slots.find((s) => s.market === mk.index && s.base !== 0);
  if (!slot) throw new Error("Open a devnet position in this market first.");
  const notional = Math.abs(slot.base) * mk.mark;
  const equity = Math.max(0, acct.collateral + slot.base * mk.mark - slot.quote);

  const legs = legsSorted.map((l, i) => ({ ...l, p: decodePool(poolAs[i]!.data) })).sort((a, b) => a.p.thresholdBps - b.p.thresholdBps);
  if (!legs.length) throw new Error("No canary pools are open for this market right now.");
  const alpha = o.alpha ?? 0.8;
  const thresholds = legs.map((l) => l.p.thresholdBps);
  const worst = Math.max(1_500, thresholds[thresholds.length - 1] + 1);
  const scen = perpLossCurve(notional, equity, mmWeight, 0.01, [0, ...thresholds, worst]);
  const plan = optimizeHedge(scen, legs.map((l) => ({ thresholdBps: l.p.thresholdBps, price: Math.max(0.001, l.priceYes) })), alpha, worst);
  if (!(plan.cost > 0)) throw new Error("Nothing to cover at this size.");
  const slip = 1 + (o.slippage ?? 0.05);
  // Round shares up a little so rounding never under-covers, as the keeper client does.
  const shares = plan.shares.map((s) => BigInt(Math.ceil(s * 1.002 * 1e6)));
  const maxCosts = shares.map((s, k) => BigInt(Math.ceil(Number(s) * Math.max(0.001, legs[k].priceYes) * slip)) + 1n);
  const mint = legs[0].p.collateralMint;
  // The on-chain re-check and three canary buys need about 560k compute units.
  const ixs: TransactionInstruction[] = [ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 })];
  ixs.push(...legs.flatMap((l) => [createAtaIdempotentIx(o.owner, o.owner, l.p.yesMint), createAtaIdempotentIx(o.owner, o.owner, l.p.noMint)]));
  ixs.push(executeHedgeIx({ owner: o.owner, market: o.market, collateralMint: mint, legs, alphaBps: Math.round(alpha * 10_000), worstDriftBps: worst, shares, maxCosts }));
  return { ixs, cost: plan.cost, maxPayout: plan.shares.reduce((a, b) => a + b, 0), side: slot.base > 0 ? "long" : "short", size: notional };
}
