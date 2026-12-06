"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { sampleAt, useLive } from "@/lib/live";
import { useChainLive, fp } from "@/lib/indexer";
import { StateBadge } from "@/components/ui";
import { money } from "@/lib/math";
import { PriceSource } from "@/components/price-source";

import { fmtPrice as price } from "@/lib/format";

/** Rows on the landing page; the rest are one click away. */
const ROWS = 6;

/** Market, mark, 1h feed risk, state, max leverage, OI used, canary volume. */
export function MarketsTable() {
  const { catalog, idx, scaleOf } = useLive();
  const { doc } = useChainLive();
  const rows = doc
    ? doc.markets.map((m) => {
        const cells = m.risk?.cells ?? [];
        const oneHour = cells[1]?.[1]?.priceYes ?? 0; // 5% drift within 1 hour
        const oi = fp(m.oiLong) * fp(m.mark);
        return { symbol: m.symbol, mark: fp(m.mark), risk1h: oneHour, state: m.risk?.state ?? 0, lev: fp(m.risk?.maxLeverage), oiUsed: m.risk ? oi / Math.max(1, fp(m.risk.oiCap)) : 0, vol: cells.flat().reduce((a, c) => a + Number(c?.volume ?? 0) / 1e6, 0) };
      })
    : catalog.slice(0, ROWS).map((m) => {
        const now = sampleAt(m, idx);
        return {
          symbol: m.symbol, mark: now.trading * scaleOf(m), risk1h: now.surface[4], state: now.state, lev: now.max_leverage,
          // The simulator models odds and depth, not trade volume.
          oiUsed: now.open_interest / Math.max(1, now.oi_cap), vol: null as number | null,
        };
      });
  return (
    <section className="mx-auto max-w-[1200px] px-5 py-14" aria-labelledby="markets-h">
      <div className="mb-5 flex items-end justify-between gap-4">
        <h2 id="markets-h" className="font-display text-2xl font-semibold tracking-tight">Live markets</h2>
        <Link href="/app" className="inline-flex items-center gap-1 text-sm text-ink-2 hover:text-ink">{catalog.length > ROWS ? `View all ${catalog.length} markets` : "View all markets"} <ArrowRight className="size-4" aria-hidden /></Link>
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
          <caption className="sr-only">Perpetual markets with their live feed risk and limits</caption>
          <thead>
            <tr className="border-b border-line text-left">
              {["Market", "Mark price", "1h feed risk (5% drift)", "Risk state", "Max leverage", "OI used", "Canary volume 24h"].map((h, i) => (
                <th key={h} scope="col" className={`px-5 py-3 font-mono text-[11px] font-normal uppercase tracking-[0.08em] text-ink-3 ${i > 0 && i !== 3 ? "text-right" : ""}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && Array.from({ length: ROWS }, (_, i) => (
              <tr key={i} className="border-b border-line last:border-0"><td colSpan={7} className="px-5 py-4"><div className="h-5 animate-pulse rounded bg-surface-3" /></td></tr>
            ))}
            {rows.map((r) => (
              <tr key={r.symbol} className="border-b border-line last:border-0 hover:bg-surface-2">
                <th scope="row" className="px-5 py-4 text-left font-display font-semibold">
                  <Link href={`/app/trade?m=${r.symbol}`} className="hover:text-ink">{r.symbol}</Link>
                </th>
                <td className="px-5 py-4 text-right font-mono">${price(r.mark)}</td>
                <td className="px-5 py-4 text-right font-mono">{(r.risk1h * 100).toFixed(1)}% chance</td>
                <td className="px-5 py-4"><StateBadge state={r.state} /></td>
                <td className="px-5 py-4 text-right font-mono">{r.lev.toFixed(1)}x</td>
                <td className="px-5 py-4 text-right font-mono">{(Math.min(1, r.oiUsed) * 100).toFixed(0)}%</td>
                <td className="px-5 py-4 text-right font-mono">{r.vol === null ? <span className="text-ink-3" title="Not modeled in simulation">n/a</span> : money(r.vol, 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!doc && rows.length > 0 && <PriceSource className="mt-3" />}
    </section>
  );
}
