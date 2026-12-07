"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowRight } from "lucide-react";
import { THRESHOLDS } from "@/lib/replay";
import { money, optimizeHedge, perpLossCurve } from "@/lib/math";
import { chance, useMarketRow, useMarketRows, BREAK_CELL } from "./data";

/** Loss if the feed breaks, and the cheapest canary basket that covers 80% of it (1 hour window). */
function useCover(notional: number, leverage: number, surface: number[]) {
  return useMemo(() => {
    const equity = notional / leverage;
    // YES prices of the 1 hour column, one per drift threshold.
    const prices = THRESHOLDS.map((_, i) => Math.max(0.005, surface[i * 3 + 1] ?? 0.05));
    const worst = 1_500;
    const scen = perpLossCurve(notional, equity, 0.05, 0.01, [0, ...THRESHOLDS, worst]);
    const plan = optimizeHedge(scen, THRESHOLDS.map((t, i) => ({ thresholdBps: t, price: prices[i] })), 0.8, worst);
    return { loss: scen[2].loss, cost: plan.cost, payout: plan.shares.reduce((a, b) => a + b, 0) };
  }, [notional, leverage, surface]);
}

export function ShieldCalc() {
  const { rows } = useMarketRows();
  const [symbol, setSymbol] = useState("SOL-PERP");
  const [side, setSide] = useState<"long" | "short">("long");
  const [size, setSize] = useState(20_000);
  const [lev, setLev] = useState(10);
  const picked = useMarketRow(symbol);
  const surface = picked?.surface ?? [];
  const c = useCover(size, lev, surface);
  const options = rows.length ? rows.map((r) => r.symbol) : ["SOL-PERP"];
  const ready = surface.length > 0;

  return (
    <section id="shield" className="scroll-mt-20 border-t border-line" aria-labelledby="shield-h">
      <div className="mx-auto max-w-[1200px] px-5 py-20 md:py-24">
        <h2 id="shield-h" className="max-w-2xl font-display text-3xl font-semibold tracking-[-0.03em] md:text-5xl">What would a broken feed cost you?</h2>
        <div className="card mt-10 grid overflow-hidden lg:grid-cols-[0.9fr_1.1fr]">
          <form className="space-y-5 border-b border-line p-6 md:p-8 lg:border-b-0 lg:border-r" onSubmit={(e) => e.preventDefault()} aria-label="Your position">
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm text-ink-2">Market
                <select className="field mt-1.5" value={symbol} onChange={(e) => setSymbol(e.target.value)}>
                  {options.map((o) => <option key={o}>{o}</option>)}
                </select>
              </label>
              <fieldset className="text-sm text-ink-2"><legend>Side</legend>
                <div className="seg mt-1.5 w-full">
                  {(["long", "short"] as const).map((x) => <button key={x} type="button" aria-pressed={side === x} onClick={() => setSide(x)} className="flex-1 capitalize">{x}</button>)}
                </div>
              </fieldset>
            </div>
            <label className="block text-sm text-ink-2">Size (USD)
              <input className="field mt-1.5" type="number" inputMode="numeric" min={100} step={100} value={size} onChange={(e) => setSize(Math.max(100, Number(e.target.value) || 100))} />
            </label>
            <label className="block text-sm text-ink-2">Leverage <span className="font-mono text-ink">{lev}x</span>
              <input className="mt-3 w-full accent-[var(--color-ink)]" type="range" min={1} max={20} value={lev} onChange={(e) => setLev(Number(e.target.value))} />
            </label>
            <p className="text-xs leading-relaxed text-ink-3">
              Live odds for {symbol}: {ready ? <span className="font-mono text-ink-2">{chance(surface[BREAK_CELL] ?? 0)}</span> : "loading"} chance of a 5% break this hour.
            </p>
          </form>

          <div className="flex flex-col justify-center p-6 md:p-10" aria-live="polite">
            {ready ? (
              <>
                <p className="font-display text-3xl font-semibold leading-tight tracking-[-0.02em] md:text-4xl">If this feed breaks, you lose about <span className="num">{money(c.loss)}</span>.</p>
                <p className="mt-3 font-display text-3xl font-semibold leading-tight tracking-[-0.02em] text-ink-3 md:text-4xl">Cover it for <span className="text-ink num">{money(c.cost)}</span>.</p>
                <p className="mt-5 text-sm leading-relaxed text-ink-2">If the {symbol} feed drifts more than 5% in the next hour, Canary Shield pays you about {money(c.payout)}.</p>
              </>
            ) : (
              <div role="status" aria-label="Loading live odds" className="space-y-3">
                <div className="h-9 w-full animate-pulse rounded bg-surface-3 motion-reduce:animate-none" />
                <div className="h-9 w-2/3 animate-pulse rounded bg-surface-3 motion-reduce:animate-none" />
              </div>
            )}
            <div className="mt-8">
              <Link href={`/app/protect?m=${symbol}`} className="pill-line h-11 px-5">Protect in app <ArrowRight className="size-4" aria-hidden /></Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
