"use client";

// The trading feed against the independent reference that Signals settle on.
// Used beside the ticket in Simple mode and at the top of the Pro screen.

import { useMemo } from "react";
import type { MarketView } from "@/lib/live";
import { priceDecimals } from "@/lib/format";
import { Card, StateBadge } from "./ui";
import { TimeChart } from "./lazy-chart";
import { PriceSource } from "./price-source";

const px = (v: number) => v.toFixed(priceDecimals(v));

export function PriceChart({ m, height = 320, badge = true, className }: { m: MarketView; height?: number; badge?: boolean; className?: string }) {
  const series = useMemo(() => {
    const h = m.history.slice(-240);
    const precision = priceDecimals(m.now.trading * m.scale);
    return [
      { id: "ref", points: h.map((s) => ({ t: s.t, v: s.reference * m.scale })), color: "--ink-3", width: 1 as const, dashed: true, lastValue: false, precision },
      { id: "trd", points: h.map((s) => ({ t: s.t, v: s.trading * m.scale })), color: "--ink", width: 2 as const, precision },
    ];
  }, [m]);
  const mark = m.now.trading * m.scale;
  return (
    <Card title="Trading feed vs reference" right={badge ? <StateBadge state={m.now.state} live /> : undefined} className={className}>
      <div className="-mt-1 mb-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-2">
        <span className="inline-flex items-center gap-2"><span className="h-0.5 w-5 rounded-full bg-ink" aria-hidden />Trading feed <span className="font-mono text-ink">{px(mark)}</span></span>
        <span className="inline-flex items-center gap-2"><span className="w-5 border-t border-dashed border-ink-3" aria-hidden />Reference <span className="font-mono text-ink">{px(m.now.reference * m.scale)}</span></span>
        <PriceSource symbol={m.symbol} className="sm:ml-auto" />
      </div>
      <TimeChart series={series} height={height} />
    </Card>
  );
}
