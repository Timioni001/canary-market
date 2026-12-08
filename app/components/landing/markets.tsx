"use client";

import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { StateBadge } from "@/components/ui";
import { fmtPrice } from "@/lib/format";
import { chance, useMarketRows, type MarketRow } from "./data";

/** Rows on the landing page; the rest are one click away. */
const ROWS = 6;

function Odds({ p }: { p: number }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-line-2 px-2.5 py-1 font-mono text-xs">
      <span className="font-semibold text-ink num">{chance(p)}</span>
      <span className="text-ink-3">chance</span>
    </span>
  );
}

const pulse = "animate-pulse rounded bg-surface-3 motion-reduce:animate-none";

function MobileCard({ r }: { r: MarketRow }) {
  return (
    <li>
      <Link href={`/app/trade?m=${r.symbol}`} className="card block p-4 transition-colors hover:border-line-2">
        <div className="flex items-center justify-between gap-3">
          <span className="font-display text-base font-semibold">{r.symbol}</span>
          <span className="font-mono text-sm num">${fmtPrice(r.price)}</span>
        </div>
        <div className="mt-3 flex items-center justify-between gap-3">
          <StateBadge state={r.state} />
          <Odds p={r.odds} />
        </div>
        <div className="mt-3 flex justify-between font-mono text-xs text-ink-3">
          <span>Score <span className="text-ink num">{Math.round(r.score)}</span></span>
          <span>Max <span className="text-ink num">{r.maxLeverage.toFixed(1)}x</span></span>
        </div>
      </Link>
    </li>
  );
}

/** Market, price, Canary Score, risk state, max leverage and the odds of a broken feed this hour. */
export function LiveMarkets() {
  const { rows: all } = useMarketRows();
  const rows = all.slice(0, ROWS);
  const empty = rows.length === 0;
  return (
    <section id="markets" className="scroll-mt-20 border-t border-line" aria-labelledby="markets-h">
      <div className="mx-auto max-w-[1200px] px-5 py-16 md:py-20">
        <div className="mb-6 flex items-end justify-between gap-4">
          <h2 id="markets-h" className="font-display text-3xl font-semibold tracking-[-0.03em] md:text-4xl">Live markets</h2>
          <Link href="/app/markets" className="inline-flex items-center gap-1 text-sm text-ink-2 hover:text-ink">View all markets <ArrowRight className="size-4" aria-hidden /></Link>
        </div>

        {/* Phones: one card per market. */}
        <ul className="grid gap-3 md:hidden" aria-label="Live markets">
          {empty
            ? Array.from({ length: ROWS }, (_, i) => <li key={i} className="card h-[124px] p-4" aria-hidden><div className={`h-5 w-1/2 ${pulse}`} /><div className={`mt-4 h-6 ${pulse}`} /><div className={`mt-4 h-4 ${pulse}`} /></li>)
            : rows.map((r) => <MobileCard key={r.symbol} r={r} />)}
        </ul>

        {/* Larger screens: a dense table. */}
        <div className="card hidden overflow-hidden md:block">
          <table className="w-full text-sm">
            <caption className="sr-only">Live markets with their Canary Score, risk state, max leverage and odds of a broken feed this hour</caption>
            <thead>
              <tr className="border-b border-line text-left">
                {["Market", "Price", "Canary Score", "Risk state", "Max leverage", "Feed breaks this hour"].map((h, i) => (
                  <th key={h} scope="col" className={`px-5 py-3 font-mono text-[11px] font-normal uppercase tracking-[0.08em] text-ink-3 ${i === 1 || i === 2 || i === 4 ? "text-right" : ""} ${i === 5 ? "text-right" : ""}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {empty && Array.from({ length: ROWS }, (_, i) => (
                <tr key={i} className="border-b border-line last:border-0"><td colSpan={6} className="px-5 py-[19px]"><div className={`h-5 ${pulse}`} /></td></tr>
              ))}
              {rows.map((r) => (
                <tr key={r.symbol} className="border-b border-line last:border-0 hover:bg-surface-2">
                  <th scope="row" className="px-5 py-4 text-left font-normal">
                    <Link href={`/app/trade?m=${r.symbol}`} className="font-display font-semibold hover:underline">{r.symbol}</Link>
                    <span className="ml-2 text-xs text-ink-3">{r.name}</span>
                  </th>
                  <td className="px-5 py-4 text-right font-mono num">${fmtPrice(r.price)}</td>
                  <td className="px-5 py-4 text-right font-mono num">{Math.round(r.score)}</td>
                  <td className="px-5 py-4"><StateBadge state={r.state} /></td>
                  <td className="px-5 py-4 text-right font-mono num">{r.maxLeverage.toFixed(1)}x</td>
                  <td className="px-5 py-4 text-right"><Odds p={r.odds} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
