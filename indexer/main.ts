/**
 * Canary Markets indexer.
 *
 *   npm run indexer      # RPC_URL, DATABASE_URL (optional), INDEXER_PORT (8787), WEBHOOK_SECRET
 *
 * Sources, in order of preference:
 *   1. Helius raw webhooks posted to /webhook (set WEBHOOK_SECRET and the
 *      webhook's auth header to the same value).
 *   2. Log subscriptions on all six programs (onLogs over the RPC websocket).
 *   3. Backfill of recent signatures on start.
 * Plus a poller that reads account state every few seconds for /live,
 * positions and risk surface cells.
 *
 * Without DATABASE_URL rows are kept in memory (bounded), which is enough
 * for a demo; with it, everything goes to Postgres (schema.sql).
 */
import { Keypair, PublicKey } from "@solana/web3.js";
import { connect, loadIdl, PROGRAMS, type Programs } from "../client/programs.ts";
import { PROGRAM_IDS } from "../client/ids.ts";
import { poolPriceYes } from "../client/amm.ts";
import { health as accountHealth } from "../client/health.ts";
import { loadWorld, riskViews, slotViews, type World } from "../keeper/chain.ts";
import { parsers, rowsFromLogs, rowsFromWebhook } from "./logs.ts";
import { MemStore, PgStore, type Store } from "./store.ts";
import { startApi } from "./api.ts";
import type { Row } from "./ingest.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
const PORT = Number(process.env.INDEXER_PORT ?? 8_787);
const POLL_MS = Number(process.env.INDEXER_POLL_MS ?? 4_000);
const IDS: Record<string, PublicKey> = {
  oracle_aggregator: PROGRAM_IDS.oracleAggregator,
  canary: PROGRAM_IDS.canary,
  risk_controller: PROGRAM_IDS.riskController,
  perp_engine: PROGRAM_IDS.perpEngine,
  protection: PROGRAM_IDS.protection,
  keeper_registry: PROGRAM_IDS.keeperRegistry,
};

const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));
const s = (x: any) => (x === undefined || x === null ? null : x.toString());

/** The /live document: everything the UI needs for its first paint. */
export function liveState(w: World, slot: number) {
  const views = riskViews(w);
  const now = Math.floor(Date.now() / 1000);
  return {
    slot,
    at: Date.now(),
    markets: w.markets.map(({ publicKey, account: m }) => {
      const r = w.risks.find((x) => x.publicKey.equals(m.riskMarket));
      const f = w.feeds.get(m.feed.toBase58())?.feed;
      return {
        key: publicKey.toBase58(),
        index: m.index,
        symbol: f?.marketId ?? `MARKET-${m.index}`,
        mark: s(m.mark), cumFunding: s(m.cumFunding), oiLong: s(m.oiLong), oiShort: s(m.oiShort), volume: s(m.volume),
        feed: f ? { trading: s(f.health.trading), reference: s(f.health.reference), deviationBps: f.health.deviationBps, confBps: f.health.confBps, streak: f.health.divergenceStreak, lastSlot: s(f.health.lastSlot), demoMode: f.demoMode } : null,
        risk: r ? {
          key: r.publicKey.toBase58(), state: r.account.state, ema: s(r.account.ema), score: s(r.account.lastScore), surface: s(r.account.lastSurface),
          deviation: s(r.account.lastDeviation), conf: s(r.account.lastConf), streak: s(r.account.lastStreak),
          maxLeverage: s(r.account.maxLeverage), marginMult: s(r.account.marginMult), oiCap: s(r.account.oiCapLive), accountCap: s(r.account.accountCapLive), reduceOnly: r.account.reduceOnly === 1,
          cells: surfaceCells(w, r.account, now),
        } : null,
      };
    }),
    exchange: w.exchangeAccount ? {
      key: w.exchange.toBase58(), insurance: s(w.exchangeAccount.insurance), feePool: s(w.exchangeAccount.feePool),
      totalCollateral: s(w.exchangeAccount.totalCollateral), adlDeficit: s(w.exchangeAccount.adlDeficit),
    } : null,
    vaults: w.vaults.map(({ publicKey, account: v }) => ({
      key: publicKey.toBase58(), kind: v.kind, riskMarket: v.riskMarket.toBase58(), nav: s(v.lastNav),
      senior: s(v.seniorValue), junior: s(v.juniorValue), budgetBps: v.budgetBps, epochSpent: s(v.epochSpent), holdings: v.nHoldings,
    })),
    accounts: w.margins.map(({ publicKey, account: a }) => {
      const h = accountHealth(BigInt(a.collateral.toString()), slotViews(a), views);
      return { key: publicKey.toBase58(), owner: a.owner.toBase58(), equity: s(h.equity), maintenance: s(h.maintenance), notional: s(h.notional) };
    }),
  };
}

function surfaceCells(w: World, r: any, now: number) {
  const out: any[][] = [];
  for (let i = 0; i < r.nThresholds; i++) {
    const row: any[] = [];
    for (let j = 0; j < r.nHorizons; j++) {
      const k = r.pools[i][j] as PublicKey;
      const p = w.pools.find((x) => x.publicKey.equals(k));
      row.push(p ? {
        pool: k.toBase58(), thresholdBps: r.thresholdsBps[i], horizonSecs: r.horizonsSecs[j], priceYes: poolPriceYes(BigInt(p.account.u.toString())),
        status: p.account.status, outcome: p.account.outcome, windowEnd: Number(p.account.windowEnd), secsLeft: Math.max(0, Number(p.account.windowEnd) - now),
        liquidity: s(p.account.l0), volume: s(p.account.volume),
      } : null);
    }
    out.push(row);
  }
  return out;
}

async function main() {
  // Read-only: a throwaway wallet is enough.
  const p: Programs = connect(Keypair.generate());
  const store: Store = process.env.DATABASE_URL ? new PgStore(process.env.DATABASE_URL) : new MemStore();
  await store.init();
  log("store ready", { kind: process.env.DATABASE_URL ? "postgres" : "memory" });

  const ps = parsers(PROGRAMS.map((name) => ({ name, programId: IDS[name], idl: loadIdl(name) })));
  const seen = new Set<string>();
  let lastIngest = 0;
  let live: unknown = { slot: 0, markets: [], vaults: [], accounts: [] };

  const api = startApi(PORT, {
    store,
    live: () => live,
    health: () => ({ ok: true, lastIngest, lagMs: lastIngest ? Date.now() - lastIngest : null, store: process.env.DATABASE_URL ? "postgres" : "memory" }),
    webhookSecret: process.env.WEBHOOK_SECRET,
    onWebhook: async (body) => ingest(rowsFromWebhook(ps, body)),
  });
  log("api listening", { port: PORT });

  async function ingest(rs: Row[]): Promise<number> {
    const fresh = rs.filter((r) => !seen.has(`${r.values.sig ?? ""}:${r.values.ix ?? ""}:${r.table}`) || !r.values.sig);
    if (!fresh.length) return 0;
    await store.write(fresh);
    for (const r of fresh) {
      if (r.values.sig) seen.add(`${r.values.sig}:${r.values.ix}:${r.table}`);
      if (r.table !== "events") api.broadcast({ type: "row", table: r.table, values: r.values });
    }
    if (seen.size > 50_000) seen.clear();
    lastIngest = Date.now();
    return fresh.length;
  }

  // Backfill recent history.
  for (const name of PROGRAMS) {
    try {
      const sigs = await p.connection.getSignaturesForAddress(IDS[name], { limit: 200 });
      for (const x of sigs.reverse()) {
        if (x.err) continue;
        const tx = await p.connection.getTransaction(x.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
        if (tx?.meta?.logMessages) await ingest(rowsFromLogs(ps, tx.meta.logMessages, x.signature, tx.slot, tx.blockTime ?? null));
      }
      log("backfilled", { program: name, n: sigs.length });
    } catch (e) {
      log("backfill failed", { program: name, error: String(e) });
    }
  }

  // Live logs.
  for (const name of PROGRAMS) {
    p.connection.onLogs(IDS[name], (l, ctx) => {
      if (l.err) return;
      ingest(rowsFromLogs(ps, l.logs, l.signature, ctx.slot, Math.floor(Date.now() / 1000))).catch((e) => log("ingest failed", { error: String(e) }));
    }, "confirmed");
  }

  // State poller.
  for (;;) {
    try {
      const [w, slot] = await Promise.all([loadWorld(p), p.connection.getSlot("confirmed")]);
      const doc = liveState(w, slot);
      live = doc;
      api.broadcast({ type: "live", ...doc });
      const rows: Row[] = [];
      for (const m of doc.markets) {
        if (m.risk) rows.push({ table: "risk_surface_snapshots", values: { risk_market: m.risk.key, slot, ts: new Date(), state: m.risk.state, max_leverage: m.risk.maxLeverage, cells: m.risk.cells } });
      }
      for (const a of w.margins) {
        for (const sv of slotViews(a.account)) {
          rows.push({ table: "positions", values: { account: a.publicKey.toBase58(), market: sv.market, base: sv.base.toString(), quote: sv.quote.toString(), collateral: a.account.collateral.toString(), slot } });
        }
      }
      await store.write(rows);
    } catch (e) {
      log("poll failed", { error: String(e).slice(0, 300) });
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
