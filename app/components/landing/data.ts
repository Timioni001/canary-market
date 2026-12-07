"use client";

// One view of each market for the landing page, from devnet when the indexer
// is live and from the simulator otherwise. Every section reads the same rows,
// so the hero card, the table and the calculator never disagree.

import { useEffect, useState } from "react";
import { sampleAt, useLive, useMarket } from "@/lib/live";
import { useChainLive, fp, type LiveMarket } from "@/lib/indexer";

export interface MarketRow {
  symbol: string;
  name: string;
  price: number;
  /** Canary Score, 0 to 100 (the smoothed feed risk score). */
  score: number;
  state: number;
  maxLeverage: number;
  /** Chance the trading feed drifts more than 5% from the reference within the hour. */
  odds: number;
  /** The full grid, thresholds down and horizons across, row by row. */
  surface: number[];
}

/** The 5% within 1 hour cell: what "the feed breaks this hour" means on this page. */
export const BREAK_CELL = 4;

function fromChain(m: LiveMarket, name: string): MarketRow | null {
  if (!m.risk) return null;
  const surface = m.risk.cells.flatMap((r) => r.map((c) => c?.priceYes ?? 0));
  return {
    symbol: m.symbol,
    name,
    price: fp(m.mark),
    score: fp(m.risk.ema) * 100,
    state: m.risk.state,
    maxLeverage: fp(m.risk.maxLeverage),
    odds: surface[BREAK_CELL] ?? 0,
    surface,
  };
}

/** Every market with a live view. Empty until the first data arrives. */
export function useMarketRows(): { rows: MarketRow[]; source: "chain" | "simulation"; at: number | null } {
  const { catalog, idx, scaleOf } = useLive();
  const { doc, source } = useChainLive();
  if (doc) {
    const names = new Map(catalog.map((m) => [m.symbol, m.name]));
    const rows = doc.markets.flatMap((m) => fromChain(m, names.get(m.symbol) ?? m.symbol) ?? []);
    return { rows, source, at: doc.at };
  }
  const rows = catalog.map((m): MarketRow => {
    const s = sampleAt(m, idx);
    return { symbol: m.symbol, name: m.name, price: s.trading * scaleOf(m), score: s.ema * 100, state: s.state, maxLeverage: s.max_leverage, odds: s.surface[BREAK_CELL] ?? 0, surface: s.surface };
  });
  return { rows, source, at: rows.length ? Date.now() : null };
}

/** One market, as soon as it can be shown (before the full catalog). */
export function useMarketRow(symbol = "SOL-PERP"): MarketRow | null {
  const sim = useMarket(symbol);
  const { doc } = useChainLive();
  const chain = doc?.markets.find((m) => m.symbol === symbol);
  if (chain) return fromChain(chain, sim?.name ?? symbol);
  if (!sim) return null;
  const s = sim.now;
  return { symbol: sim.symbol, name: sim.name, price: s.trading * sim.scale, score: s.ema * 100, state: s.state, maxLeverage: s.max_leverage, odds: s.surface[BREAK_CELL] ?? 0, surface: s.surface };
}

/** "4%", "<1%" or "62%": odds the way a prediction market shows them. */
export function chance(p: number): string {
  const v = p * 100;
  if (v > 0 && v < 1) return "<1%";
  return `${Math.round(v)}%`;
}

/** Seconds since `at`, refreshed every second. */
export function useAgo(at: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return at === null ? null : Math.max(0, Math.round((now - at) / 1000));
}
