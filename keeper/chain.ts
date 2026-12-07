/**
 * Chain access for the keeper: read a Snapshot, and build the crank
 * transactions. Every crank goes through keeper_registry so the keeper is
 * credited and rate limited on-chain.
 */
import { ComputeBudgetProgram, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type AddressLookupTableAccount, type TransactionInstruction } from "@solana/web3.js";
import { AnchorUtils, PullFeed } from "@switchboard-xyz/on-demand";
import { BN } from "../client/anchor.ts";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { ammFor } from "../client/amm.ts";
import type { Programs } from "../client/programs.ts";
import { PROGRAM_IDS as P, TASK } from "../client/ids.ts";
import * as pda from "../client/pda.ts";
import { decodeFeed, decodeQueue, windowFinalized, FEED, type MarketFeed } from "../client/decode.ts";
import { health, type MarketRiskView, type SlotView } from "../client/health.ts";
import type { Snapshot, Planned } from "./plan.ts";
import { quote, symbolOf, type Quote } from "./publisher.ts";
import { solvencyLeaves } from "./solvency.ts";
import { buildTree, fromHex } from "../client/merkle.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Acc<T = any> = { publicKey: PublicKey; account: T };
const big = (x: any): bigint => BigInt(x.toString());
const num = (x: any): number => Number(x.toString());

export interface World {
  feeds: Map<string, { key: PublicKey; feed: MarketFeed }>;
  risks: Acc[];
  markets: Acc[];
  margins: Acc[];
  pools: Acc[];
  vaults: Acc[];
  /** Protection LP positions, for the solvency tree. */
  lps: Acc[];
  /** The posted solvency root, if any. */
  solvency: any | null;
  exchange: PublicKey;
  /** The Exchange account (insurance, fee pool, collateral, ADL deficit), if initialized. */
  exchangeAccount: any | null;
}

export async function loadWorld(p: Programs): Promise<World> {
  const acc = (prog: keyof Programs, name: string) => ((p[prog] as any).account[name].all() as Promise<Acc[]>);
  const exchange = pda.exchangePda();
  const [risks, markets, margins, pools, vaults, feedInfos, exchangeAccount, lps, solvency] = await Promise.all([
    acc("risk_controller", "riskMarket"),
    acc("perp_engine", "perpMarket"),
    acc("perp_engine", "marginAccount"),
    acc("canary", "pool"),
    acc("protection", "vault"),
    p.connection.getProgramAccounts(P.oracleAggregator, { filters: [{ dataSize: FEED.size }] }),
    (p.perp_engine as any).account.exchange.fetchNullable(exchange) as Promise<any>,
    acc("protection", "lpPosition"),
    (p.perp_engine as any).account.solvencyRoot.fetchNullable(pda.solvencyPda(exchange)) as Promise<any>,
  ]);
  const feeds = new Map<string, { key: PublicKey; feed: MarketFeed }>();
  for (const f of feedInfos) feeds.set(f.pubkey.toBase58(), { key: f.pubkey, feed: decodeFeed(f.account.data as Buffer) });
  return { feeds, risks, markets, margins, pools, vaults, lps, solvency, exchange, exchangeAccount };
}

/** Market risk views for off-chain health, from PerpMarket + RiskMarket. */
export function riskViews(w: World): MarketRiskView[] {
  return w.markets.map(({ account: m }) => {
    const r = w.risks.find((x) => x.publicKey.equals(m.riskMarket))?.account;
    return {
      index: m.index,
      mark: big(m.mark),
      mmWeight: big(m.mmWeight),
      imWeight: big(m.imWeight),
      maxLeverage: r ? big(r.maxLeverage) : 0n,
      marginMult: r ? big(r.marginMult) : 0n,
      cumFunding: big(m.cumFunding),
    };
  });
}

const EPOCH_SECS = 86_400;
const RAW_PER_UNIT = 1_000_000n; // 1e12 Fp to 6-decimal token units

/** Auto-protection budget left this epoch, in token units (mirrors logic::budget_left). */
export function vaultBudgetLeft(v: any, now: number): bigint {
  const spent = now - num(v.epochStart) >= EPOCH_SECS ? 0n : big(v.epochSpent);
  const cap = (big(v.lastNav) * BigInt(v.budgetBps)) / 10_000n;
  return cap > spent ? (cap - spent) / RAW_PER_UNIT : 0n;
}

/** Last auto-protect time per vault, kept by this keeper process. */
export const lastProtect = new Map<string, number>();

export async function snapshot(p: Programs, w: World): Promise<Snapshot> {
  const [slot, queues] = await Promise.all([
    p.connection.getSlot("confirmed"),
    p.connection.getMultipleAccountsInfo(w.markets.map((m) => m.account.eventQueue)),
  ]);
  const views = riskViews(w);
  const now = Math.floor(Date.now() / 1000);
  return {
    slot,
    now,
    feeds: [...w.feeds.values()].map((f) => ({ key: f.key.toBase58(), lastSlot: Number(f.feed.health.lastSlot) })),
    risks: w.risks.map((r) => ({ key: r.publicKey.toBase58(), feed: r.account.feed.toBase58(), lastSlot: num(r.account.lastSlot) })),
    markets: w.markets.map((m, i) => ({
      key: m.publicKey.toBase58(),
      index: m.account.index,
      fundingLastTs: num(m.account.fundingLastTs),
      queueCount: queues[i] ? decodeQueue(queues[i]!.data as Buffer).count : 0,
    })),
    accounts: w.margins.map((a) => {
      const h = health(big(a.account.collateral), slotViews(a.account), views);
      return { key: a.publicKey.toBase58(), equity: h.equity, maintenance: h.maintenance };
    }),
    pools: w.pools.map((pl) => {
      const f = w.feeds.get(pl.account.feed.toBase58())?.feed;
      const fin = f ? windowFinalized(f, pl.account.windowIndex, big(pl.account.windowStart), big(pl.account.windowEnd)) : null;
      return { key: pl.publicKey.toBase58(), status: pl.account.status, windowEnd: num(pl.account.windowEnd), freezeSecs: num(pl.account.freezeSecs), finalized: fin === true };
    }),
    riskState: Object.fromEntries(w.risks.map((r) => [r.publicKey.toBase58(), r.account.state as number])),
    exchange: w.exchangeAccount
      ? { desert: w.exchangeAccount.desert === 1, insurance: big(w.exchangeAccount.insurance), adlDeficit: big(w.exchangeAccount.adlDeficit) }
      : undefined,
    backstopVaults: w.vaults
      .filter((v) => v.account.kind === 0 && v.account.perpExchange.equals(w.exchange) && big(v.account.seniorValue) + big(v.account.juniorValue) > 0n)
      .map((v) => v.publicKey.toBase58()),
    solvencyTs: w.exchangeAccount && w.margins.length > 0 ? (w.solvency ? num(w.solvency.postedTs) : 0) : undefined,
    vaults: w.vaults.map((v) => ({
      key: v.publicKey.toBase58(),
      risk: v.account.riskMarket.toBase58(),
      stateMin: v.account.protectStateMin,
      lastProtectTs: lastProtect.get(v.publicKey.toBase58()) ?? 0,
      budgetLeft: vaultBudgetLeft(v.account, now),
    })),
  };
}

export function slotViews(m: any): SlotView[] {
  return (m.slots as any[]).filter((s) => s.active === 1).map((s) => ({ market: s.market, base: big(s.base), quote: big(s.quote), lastCumFunding: big(s.lastCumFunding) }));
}

/** (PerpMarket, MarketFeed, RiskMarket) triples for every market the account touches. */
export function marketTriples(w: World, margin: any) {
  const out: { pubkey: PublicKey; isSigner: false; isWritable: false }[] = [];
  for (const s of slotViews(margin)) {
    const m = w.markets.find((x) => x.account.index === s.market);
    if (!m) continue;
    for (const k of [m.publicKey, m.account.feed, m.account.riskMarket]) out.push({ pubkey: k, isSigner: false, isWritable: false });
  }
  return out;
}

export class Actions {
  private sb?: Promise<any>;
  private p: Programs;
  private w: () => World;
  constructor(p: Programs, w: () => World) {
    this.p = p;
    this.w = w;
  }

  private get owner(): PublicKey { return this.p.provider.wallet.publicKey; }

  private crank(kind: number, target: PublicKey) {
    const registry = pda.registryPda();
    return { registry, keeper: pda.keeperPda(registry, this.owner), task: pda.taskPda(target, kind), owner: this.owner, systemProgram: SystemProgram.programId };
  }

  async send(ixs: TransactionInstruction[], luts: AddressLookupTableAccount[] = [], cu = 400_000): Promise<string> {
    const { blockhash, lastValidBlockHeight } = await this.p.connection.getLatestBlockhash("confirmed");
    const msg = new TransactionMessage({
      payerKey: this.owner,
      recentBlockhash: blockhash,
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000 }), ...ixs],
    }).compileToV0Message(luts);
    const tx = await this.p.provider.wallet.signTransaction(new VersionedTransaction(msg));
    const sig = await this.p.connection.sendTransaction(tx, { maxRetries: 0 });
    const res = await this.p.connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
    if (res.value.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(res.value.err)}`);
    return sig;
  }

  private quotes = new Map<string, { at: number; q: Quote | null }>();

  /** Exchange median for a market, cached for 5 seconds. */
  private async refQuote(marketId: string): Promise<Quote | null> {
    const sym = symbolOf(marketId);
    const c = this.quotes.get(sym);
    if (c && Date.now() - c.at < 5_000) return c.q;
    const q = await quote(sym);
    this.quotes.set(sym, { at: Date.now(), q });
    return q;
  }

  /**
   * One transaction: this keeper's reference price (if it is a publisher on
   * the feed), the Switchboard crank (only when the feed has one), then
   * update_feeds with the Pyth sponsored feed.
   */
  async oracle(feedKey: PublicKey): Promise<string> {
    const f = this.w().feeds.get(feedKey.toBase58());
    if (!f) throw new Error("unknown feed");
    const ixs: TransactionInstruction[] = [];
    let luts: AddressLookupTableAccount[] = [];
    const keeper = pda.keeperPda(pda.registryPda(), this.owner);
    if (f.feed.publishers.some((x) => x.active && x.authority.equals(this.owner))) {
      const q = await this.refQuote(f.feed.marketId);
      if (q) {
        ixs.push(await (this.p.oracle_aggregator.methods as any).submitPrice(new BN(q.price.toString()))
          .accounts({ marketFeed: feedKey, keeper, authority: this.owner })
          .instruction());
      }
    }
    if (!f.feed.switchboardFeed.equals(PublicKey.default)) {
      this.sb ??= AnchorUtils.loadProgramFromConnection(this.p.connection as any);
      const pull = new PullFeed(await this.sb, f.feed.switchboardFeed);
      const [sbIxs, , , sbLuts] = await pull.fetchUpdateIx({ numSignatures: 1, payer: this.owner });
      ixs.push(...(sbIxs ?? []));
      luts = sbLuts ?? [];
    }
    const priceUpdate = pda.pythPriceFeedAccount(f.feed.pythFeedId);
    ixs.push(await (this.p.keeper_registry.methods as any).crankUpdateFeeds()
      .accounts({ ...this.crank(TASK.OracleUpdate, feedKey), marketFeed: feedKey, priceUpdate, switchboardFeed: f.feed.switchboardFeed, oracleProgram: P.oracleAggregator })
      .instruction());
    return this.send(ixs, luts);
  }

  async risk(riskKey: PublicKey): Promise<string> {
    const r = this.w().risks.find((x) => x.publicKey.equals(riskKey));
    if (!r) throw new Error("unknown risk market");
    const pools = (r.account.pools as PublicKey[][]).flat().filter((k) => !k.equals(PublicKey.default));
    const ix = await (this.p.keeper_registry.methods as any).crankUpdateRisk()
      .accounts({ ...this.crank(TASK.RiskUpdate, riskKey), riskMarket: riskKey, feed: r.account.feed, riskOracle: pda.riskOraclePda(riskKey), riskProgram: P.riskController })
      .remainingAccounts(pools.map((pubkey) => ({ pubkey, isSigner: false, isWritable: false })))
      .instruction();
    // A full 3 x 3 grid measured about 985k CU on devnet; ask for the maximum.
    return this.send([ix], [], 1_400_000);
  }

  async funding(marketKey: PublicKey): Promise<string> {
    const m = this.market(marketKey);
    const ix = await (this.p.keeper_registry.methods as any).crankFunding()
      .accounts({ ...this.crank(TASK.Funding, marketKey), exchange: this.w().exchange, market: marketKey, feed: m.feed, riskMarket: m.riskMarket, book: m.book, perpProgram: P.perpEngine })
      .instruction();
    return this.send([ix]);
  }

  async events(marketKey: PublicKey, limit = 8): Promise<string> {
    const m = this.market(marketKey);
    const info = await this.p.connection.getAccountInfo(m.eventQueue);
    if (!info) throw new Error("queue missing");
    const q = decodeQueue(info.data as Buffer);
    const makers = [...new Set(q.events.slice(0, limit).map((e) => e.maker.toBase58()))].map((k) => ({ pubkey: new PublicKey(k), isSigner: false, isWritable: true }));
    if (makers.length === 0) throw new Error("NoWork");
    const ix = await (this.p.keeper_registry.methods as any).crankEvents(limit)
      .accounts({ ...this.crank(TASK.Events, marketKey), exchange: this.w().exchange, vault: pda.exchangeVaultPda(this.w().exchange), market: marketKey, eventQueue: m.eventQueue, perpProgram: P.perpEngine })
      .remainingAccounts(makers)
      .instruction();
    return this.send([ix], [], 1_000_000);
  }

  async pool(poolKey: PublicKey, action: string): Promise<string> {
    const pl = this.w().pools.find((x) => x.publicKey.equals(poolKey));
    if (!pl) throw new Error("unknown pool");
    const ix = action === "freeze"
      ? await (this.p.canary.methods as any).freeze().accounts({ pool: poolKey }).instruction()
      : await (this.p.keeper_registry.methods as any).crankSettle()
          .accounts({ ...this.crank(TASK.Settle, poolKey), pool: poolKey, feed: pl.account.feed, canaryProgram: P.canary })
          .instruction();
    return this.send([ix]);
  }

  /** Liquidate the target's largest position. The keeper's own margin account takes over what the book cannot absorb. */
  async liquidate(targetKey: PublicKey, maxLots = 1_000_000n): Promise<string> {
    const w = this.w();
    const t = w.margins.find((x) => x.publicKey.equals(targetKey));
    if (!t) throw new Error("unknown account");
    const slots = slotViews(t.account).sort((a, b) => (abs(b.base) > abs(a.base) ? 1 : -1));
    const s = slots[0];
    if (!s) throw new Error("NothingToLiquidate");
    const mk = w.markets.find((x) => x.account.index === s.market)!;
    const mine = pda.marginPda(w.exchange, this.owner);
    const myMargin = w.margins.find((x) => x.publicKey.equals(mine));
    const triples = [...marketTriples(w, t.account), ...(myMargin ? marketTriples(w, myMargin.account) : [])];
    const ix = await (this.p.perp_engine.methods as any).liquidate(new BN(maxLots.toString()))
      .accounts({
        exchange: w.exchange, vault: pda.exchangeVaultPda(w.exchange), market: mk.publicKey, feed: mk.account.feed, riskMarket: mk.account.riskMarket,
        book: mk.account.book, eventQueue: mk.account.eventQueue, target: targetKey, liquidatorMargin: mine, liquidator: this.owner,
      })
      .remainingAccounts(dedupe(triples))
      .instruction();
    return this.send([ix], [], 1_200_000);
  }

  /**
   * Mark the vault's NAV and auto-buy YES on the canary that covers the
   * nearest horizon at the middle threshold, in one transaction (the
   * program requires a NAV marked in the same slot).
   */
  async protect(vaultKey: PublicKey): Promise<string> {
    const w = this.w();
    const v = w.vaults.find((x) => x.publicKey.equals(vaultKey));
    if (!v) throw new Error("unknown vault");
    const r = w.risks.find((x) => x.publicKey.equals(v.account.riskMarket));
    if (!r) throw new Error("unknown risk market");
    const pool = pickProtectionPool(r.account, w.pools);
    if (!pool) throw new Error("NoWork: no open canary");
    const now = Math.floor(Date.now() / 1000);
    const budget = vaultBudgetLeft(v.account, now);
    const amm = ammFor(pool.account);
    const shares = amm.sharesForBudget(budget, amm.priceYes(pool.account));
    if (shares === 0n) throw new Error("BudgetExhausted");
    const holdings = (v.account.holdings as PublicKey[]).slice(0, v.account.nHoldings);
    const navIx = await (this.p.protection.methods as any).updateNav()
      .accounts({ vault: vaultKey, vaultToken: v.account.vaultToken })
      .remainingAccounts(holdings.flatMap((pk) => [
        { pubkey: pk, isSigner: false, isWritable: false },
        { pubkey: pda.vaultYesPda(vaultKey, pk), isSigner: false, isWritable: false },
      ]))
      .instruction();
    const buyIx = await (this.p.protection.methods as any).autoProtect(new BN(shares.toString()), new BN(budget.toString()))
      .accounts({
        vault: vaultKey, vaultToken: v.account.vaultToken, riskMarket: r.publicKey, pool: pool.publicKey, poolVault: pool.account.vault,
        yesMint: pool.account.yesMint, noMint: pool.account.noMint, vaultYes: pda.vaultYesPda(vaultKey, pool.publicKey), vaultNo: pda.vaultNoPda(vaultKey, pool.publicKey),
        payer: this.owner, canaryProgram: P.canary, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
      })
      .instruction();
    const sig = await this.send([navIx, buyIx], [], 800_000);
    lastProtect.set(vaultKey.toBase58(), now);
    return sig;
  }

  /** Vault waterfall: junior then senior repay the exchange deficit once insurance is empty. */
  async backstop(vaultKey: PublicKey): Promise<string> {
    const w = this.w();
    const v = w.vaults.find((x) => x.publicKey.equals(vaultKey));
    if (!v) throw new Error("unknown vault");
    const ix = await (this.p.protection.methods as any).backstop()
      .accounts({ vault: vaultKey, vaultToken: v.account.vaultToken, exchange: w.exchange, perpVault: pda.exchangeVaultPda(w.exchange), perpProgram: P.perpEngine, tokenProgram: TOKEN_PROGRAM_ID })
      .instruction();
    return this.send([ix]);
  }

  /**
   * Proof of solvency: hash every account's equity and every LP position
   * into a Merkle tree, post the root on chain, then publish the leaves so
   * anyone can rebuild the root and find their own balance.
   */
  async solvency(): Promise<string> {
    const w = this.w();
    const slot = await this.p.connection.getSlot("confirmed");
    const views = riskViews(w);
    const margins = w.margins.map((a) => ({
      account: a.publicKey.toBase58(), owner: a.account.owner.toBase58(),
      equityFp: health(big(a.account.collateral), slotViews(a.account), views).equity,
    }));
    const vaults = w.vaults.map((v) => ({
      key: v.publicKey.toBase58(), seniorValue: big(v.account.seniorValue), juniorValue: big(v.account.juniorValue),
      seniorShares: big(v.account.seniorShares), juniorShares: big(v.account.juniorShares),
    }));
    const lps = w.lps.map((l) => ({
      account: l.publicKey.toBase58(), owner: l.account.owner.toBase58(), vault: l.account.vault.toBase58(),
      seniorShares: big(l.account.seniorShares), juniorShares: big(l.account.juniorShares),
    }));
    const { leaves, marginLiabilities } = solvencyLeaves(margins, vaults, lps);
    const tree = await buildTree(leaves);
    const ix = await (this.p.perp_engine.methods as any)
      .postSolvencyRoot(Array.from(fromHex(tree.root)), leaves.length, new BN(marginLiabilities.toString()), new BN(slot))
      .accounts({
        exchange: w.exchange, vault: pda.exchangeVaultPda(w.exchange), solvency: pda.solvencyPda(w.exchange),
        keeper: pda.keeperPda(pda.registryPda(), this.owner), publisher: this.owner, systemProgram: SystemProgram.programId,
      })
      .instruction();
    const sig = await this.send([ix]);
    await publishTree({ root: tree.root, snapshotSlot: slot, signature: sig, marginLiabilities: marginLiabilities.toString(), leaves: tree.leaves.map((l) => ({ ...l, amount: l.amount.toString() })) });
    return sig;
  }

  private market(k: PublicKey): any {
    const m = this.w().markets.find((x) => x.publicKey.equals(k));
    if (!m) throw new Error("unknown market");
    return m.account;
  }

  /** Dispatch a planned task. */
  run(t: Planned): Promise<string> {
    const k = t.kind === "solvency" ? PublicKey.default : new PublicKey(t.target);
    switch (t.kind) {
      case "liquidate": return this.liquidate(k);
      case "oracle": return this.oracle(k);
      case "risk": return this.risk(k);
      case "funding": return this.funding(k);
      case "events": return this.events(k);
      case "settle": return this.pool(k, t.action ?? "settle");
      case "protect": return this.protect(k);
      case "backstop": return this.backstop(k);
      case "solvency": return this.solvency();
      default: throw new Error(`no action for ${t.kind}`);
    }
  }
}

/** Open pool at the shortest horizon, preferring the middle threshold. */
export function pickProtectionPool(risk: any, pools: Acc[]): Acc | undefined {
  const grid = risk.pools as PublicKey[][];
  const open = (k: PublicKey) => pools.find((p) => p.publicKey.equals(k) && p.account.status === 0);
  const nT = risk.nThresholds as number, nH = risk.nHorizons as number;
  const mid = Math.floor(nT / 2);
  for (let j = 0; j < nH; j++) {
    for (const i of [mid, ...Array.from({ length: nT }, (_, k) => k).filter((k) => k !== mid)]) {
      const k = grid[i]?.[j];
      if (k && !k.equals(PublicKey.default)) {
        const p = open(k);
        if (p) return p;
      }
    }
  }
  return undefined;
}

const abs = (x: bigint) => (x < 0n ? -x : x);

function dedupe<T extends { pubkey: PublicKey }>(xs: T[]): T[] {
  const seen = new Set<string>();
  // Keep whole triples: a market seen twice is dropped as a unit.
  const out: T[] = [];
  for (let i = 0; i < xs.length; i += 3) {
    const k = xs[i].pubkey.toBase58();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(...xs.slice(i, i + 3));
  }
  return out;
}


/**
 * Publish the solvency tree leaves to the API Worker (POST /solvency, bearer
 * SOLVENCY_PUBLISH_TOKEN, a Workers Secret on the other side). Without both
 * env vars the root is still posted on chain; only the public leaf list is
 * skipped.
 */
export async function publishTree(body: unknown): Promise<void> {
  const url = process.env.SOLVENCY_PUBLISH_URL, token = process.env.SOLVENCY_PUBLISH_TOKEN;
  if (!url || !token) return;
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`publish tree: HTTP ${r.status}`);
}
