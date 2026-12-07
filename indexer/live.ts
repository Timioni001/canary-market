/**
 * The /live document the app paints first: markets, risk surface, vaults,
 * the exchange ledger and account health. Pure, shared by the Node indexer
 * and the Cloudflare operator.
 */
import type { PublicKey } from "@solana/web3.js";
import { ammFor } from "../client/amm.ts";
import { health as accountHealth } from "../client/health.ts";
import { riskViews, slotViews, type World } from "../keeper/chain.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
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
        pool: k.toBase58(), thresholdBps: r.thresholdsBps[i], horizonSecs: r.horizonsSecs[j], priceYes: ammFor(p.account).priceYes(p.account),
        status: p.account.status, outcome: p.account.outcome, windowEnd: Number(p.account.windowEnd), secsLeft: Math.max(0, Number(p.account.windowEnd) - now),
        liquidity: s(p.account.l0), volume: s(p.account.volume),
      } : null);
    }
    out.push(row);
  }
  return out;
}
