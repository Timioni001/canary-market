/**
 * Trading helpers shared by agents, the demo runner and tests: perp orders,
 * canary trades and one-tap hedges. Each method returns instructions so
 * callers can batch them; `send` signs with the trader's wallet.
 */
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedTransaction, type Keypair, type TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { AnchorProvider, BN, Program, Wallet } from "./anchor.ts";
import type { Programs, ProgramName } from "./programs.ts";
import { PROGRAMS } from "./programs.ts";
import { PROGRAM_IDS as P } from "./ids.ts";
import * as pda from "./pda.ts";
import { optimizeHedge, perpLossCurve, type HedgePlan } from "./hedge.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Acc = { publicKey: PublicKey; account: any };
const bn = (x: bigint | number) => new BN(x.toString());

export const RAW = 1e12;
export const fpToNum = (x: any) => Number(BigInt(x.toString())) / RAW;

export class Trader {
  readonly programs: Programs;
  readonly me: PublicKey;
  readonly exchange = pda.exchangePda();

  readonly wallet: Keypair;

  constructor(base: Programs, wallet: Keypair) {
    this.wallet = wallet;
    const provider = new AnchorProvider(base.connection, new Wallet(wallet), { commitment: "confirmed" });
    const out = { provider, connection: base.connection } as Programs;
    for (const n of PROGRAMS) out[n as ProgramName] = new Program((base[n as ProgramName] as Program).idl, provider);
    this.programs = out;
    this.me = wallet.publicKey;
  }

  private m(name: ProgramName): any {
    return (this.programs[name] as Program).methods;
  }

  get margin(): PublicKey {
    return pda.marginPda(this.exchange, this.me);
  }

  ata(mint: PublicKey, owner = this.me): PublicKey {
    return getAssociatedTokenAddressSync(mint, owner, true);
  }

  ensureAta(mint: PublicKey, owner = this.me): TransactionInstruction {
    return createAssociatedTokenAccountIdempotentInstruction(this.me, this.ata(mint, owner), owner, mint);
  }

  async send(ixs: TransactionInstruction[], cu = 600_000): Promise<string> {
    const c = this.programs.connection;
    const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash("confirmed");
    const msg = new TransactionMessage({ payerKey: this.me, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs] }).compileToV0Message();
    const tx = new VersionedTransaction(msg);
    tx.sign([this.wallet]);
    const sig = await c.sendTransaction(tx);
    const res = await c.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
    if (res.value.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(res.value.err)}`);
    return sig;
  }

  // ---------------------------------------------------------------- perp

  async openAccount(collateralMint: PublicKey, amount: bigint): Promise<TransactionInstruction[]> {
    const ixs: TransactionInstruction[] = [];
    if (!(await this.programs.connection.getAccountInfo(this.margin))) {
      ixs.push(await this.m("perp_engine").createMarginAccount().accounts({ exchange: this.exchange, margin: this.margin, owner: this.me }).instruction());
    }
    if (amount > 0n) ixs.push(await this.deposit(collateralMint, amount));
    return ixs;
  }

  deposit(collateralMint: PublicKey, amount: bigint): Promise<TransactionInstruction> {
    return this.m("perp_engine").deposit(bn(amount))
      .accounts({ exchange: this.exchange, vault: pda.exchangeVaultPda(this.exchange), margin: this.margin, ownerCollateral: this.ata(collateralMint), owner: this.me, tokenProgram: TOKEN_PROGRAM_ID })
      .instruction();
  }

  /**
   * Place an order. `price` and `size` are in quote and base units; they are
   * converted to ticks and lots from the market's tick and lot sizes.
   * `others` are the account's other markets, as (market, feed, risk) triples.
   */
  async order(market: Acc, o: { side: 0 | 1; type: 0 | 1 | 2 | 3; price: number; size: number; clientId?: number; reduceOnly?: boolean }, others: Acc[] = []): Promise<TransactionInstruction> {
    const a = market.account;
    const ticks = Math.max(1, Math.round(o.price / fpToNum(a.tickSize)));
    const lots = Math.max(1, Math.floor(o.size / fpToNum(a.lotSize)));
    return this.m("perp_engine").placeOrder({ side: o.side, orderType: o.type, price: bn(ticks), size: bn(lots), clientId: bn(o.clientId ?? 0), reduceOnly: o.reduceOnly ?? false })
      .accounts({
        exchange: this.exchange, vault: pda.exchangeVaultPda(this.exchange), market: market.publicKey, feed: a.feed, riskMarket: a.riskMarket,
        book: a.book, eventQueue: a.eventQueue, margin: this.margin, owner: this.me,
      })
      .remainingAccounts(others.flatMap((m) => [m.publicKey, m.account.feed, m.account.riskMarket].map((pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false }))))
      .instruction();
  }

  cancel(market: Acc, side: 0 | 1, orderId: bigint): Promise<TransactionInstruction> {
    return this.m("perp_engine").cancelOrder(side, bn(orderId))
      .accounts({ market: market.publicKey, book: market.account.book, margin: this.margin, owner: this.me })
      .instruction();
  }

  // ---------------------------------------------------------------- canary

  private tradeAccounts(pool: Acc) {
    const a = pool.account;
    return {
      pool: pool.publicKey, vault: a.vault, yesMint: a.yesMint, noMint: a.noMint,
      traderCollateral: this.ata(a.collateralMint), traderYes: this.ata(a.yesMint), traderNo: this.ata(a.noMint),
      trader: this.me, tokenProgram: TOKEN_PROGRAM_ID,
    };
  }

  /** Buy `shares` (token units) of YES (0) or NO (1), paying at most `maxCost`. Creates outcome token accounts if needed. */
  async buyCanary(pool: Acc, side: 0 | 1, shares: bigint, maxCost: bigint): Promise<TransactionInstruction[]> {
    return [
      this.ensureAta(pool.account.yesMint),
      this.ensureAta(pool.account.noMint),
      await this.m("canary").buy(side, bn(shares), bn(maxCost)).accounts(this.tradeAccounts(pool)).instruction(),
    ];
  }

  async sellCanary(pool: Acc, side: 0 | 1, shares: bigint, minOut: bigint): Promise<TransactionInstruction> {
    return this.m("canary").sell(side, bn(shares), bn(minOut)).accounts(this.tradeAccounts(pool)).instruction();
  }

  async redeem(pool: Acc, side: 0 | 1, amount: bigint): Promise<TransactionInstruction> {
    return this.m("canary").redeem(side, bn(amount)).accounts(this.tradeAccounts(pool)).instruction();
  }

  // ---------------------------------------------------------------- hedge

  /**
   * One-tap protection: size the hedge with the same optimizer the program
   * re-runs, then send execute_hedge. `legs` are pools of one horizon in
   * ascending threshold order; `prices` their live YES prices.
   */
  async hedge(market: Acc, legs: Acc[], prices: number[], o: { equity: number; notional: number; alpha?: number; worstDriftBps?: number; slippage?: number }): Promise<{ ixs: TransactionInstruction[]; plan: HedgePlan }> {
    const alpha = o.alpha ?? 0.8;
    const thresholds = legs.map((l) => l.account.thresholdBps as number);
    const worst = Math.max(o.worstDriftBps ?? 1_500, thresholds[thresholds.length - 1] + 1);
    const scen = perpLossCurve(o.notional, o.equity, fpToNum(market.account.mmWeight), 0.01, [0, ...thresholds, worst]);
    const plan = optimizeHedge(scen, thresholds.map((t, k) => ({ thresholdBps: t, price: prices[k] })), alpha, worst);
    const slip = 1 + (o.slippage ?? 0.05);
    // Round shares up a little so rounding never under-covers.
    const shares = plan.shares.map((s) => BigInt(Math.ceil(s * 1.002 * 1e6)));
    const maxCosts = shares.map((s, k) => BigInt(Math.ceil(Number(s) * prices[k] * slip)) + 1n);
    const collateral = legs[0].account.collateralMint as PublicKey;
    const ixs = legs.flatMap((l) => [this.ensureAta(l.account.yesMint), this.ensureAta(l.account.noMint)]);
    ixs.push(
      await this.m("protection").executeHedge({
        alphaBps: Math.round(alpha * 10_000), worstDriftBps: worst, shares: shares.map(bn), maxCosts: maxCosts.map(bn),
        maxTotalCost: bn(maxCosts.reduce((a, b) => a + b, 0n)),
      })
        .accounts({ perpMarket: market.publicKey, margin: this.margin, owner: this.me, userCollateral: this.ata(collateral), user: this.me, canaryProgram: P.canary, tokenProgram: TOKEN_PROGRAM_ID })
        .remainingAccounts(legs.flatMap((l) => [l.publicKey, l.account.vault, l.account.yesMint, l.account.noMint, this.ata(l.account.yesMint), this.ata(l.account.noMint)].map((pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true }))))
        .instruction(),
    );
    return { ixs, plan };
  }
}
