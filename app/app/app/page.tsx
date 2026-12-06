"use client";

import Link from "next/link";
import { useLive } from "@/lib/live";
import { PageHead } from "@/components/shell";
import { Card, Heatmap, ScoreRing, Spark, StateBadge, STATE_TEXT } from "@/components/ui";
import { TriangleAlert } from "lucide-react";
import { FirstTradeGuide } from "@/components/onboarding";
import { money, pct } from "@/lib/math";
import { hottest } from "@/lib/explain";
import { PriceSource } from "@/components/price-source";

function fmtPrice(v: number) {
  return v >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 0 }) : v >= 10 ? v.toFixed(2) : v.toFixed(4);
}

/** Drift from the reference. Past 1% it is flagged with weight and an icon, not colour. */
function Drift({ bps }: { bps: number }) {
  const hot = Math.abs(bps) > 100;
  return (
    <span className={`inline-flex items-center justify-end gap-1 ${hot ? "font-semibold text-ink" : "text-ink-2"}`}>
      {hot && <TriangleAlert className="size-3.5" aria-label="Drift above 1%" />}
      {(bps / 100).toFixed(2)}%
    </span>
  );
}

export default function Markets() {
  const { markets, idx, ready, scaleOf } = useLive();
  return (
    <>
      <PageHead tag="Markets" title="Perps that price their own oracle risk.">
        Every market is paired with canaries: prediction markets on whether its price feed drifts away from the real market. Their odds set leverage, caps and liquidation rules live.
      </PageHead>
      <FirstTradeGuide />

      {!ready && (
        <div className="grid gap-4 md:grid-cols-2" role="status" aria-busy="true" aria-label="Loading markets">
          {Array.from({ length: 4 }, (_, k) => <div key={k} className="h-56 animate-pulse rounded-[var(--radius-card)] bg-surface-2 motion-reduce:animate-none" />)}
        </div>
      )}

      {ready && (
        <div className="card hidden overflow-x-auto lg:block">
          <table className="w-full text-sm">
            <caption className="sr-only">Perpetual markets with feed risk and live limits</caption>
            <thead>
              <tr className="border-b border-line text-left">
                {["Market", "Mark", "Drift vs reference", "Risk state", "Score", "Hottest canary", "Max leverage", "OI cap", "Trend"].map((h, i) => (
                  <th key={h} scope="col" className={`px-4 py-3 font-mono text-[11px] font-normal uppercase tracking-[0.08em] text-ink-3 ${[1, 2, 4, 6, 7].includes(i) ? "text-right" : ""}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {markets.map((m) => {
                const s = m.replay.on.samples;
                const now = s[Math.min(idx, s.length - 1)];
                const hist = s.slice(Math.max(0, idx - 60), idx + 1);
                const hot = hottest(now);
                return (
                  <tr key={m.symbol} className="border-b border-line last:border-0 hover:bg-surface-2">
                    <th scope="row" className="px-4 py-4 text-left font-display font-semibold"><Link href={`/app/trade?m=${m.symbol}`} className="hover:text-ink">{m.symbol}</Link></th>
                    <td className="px-4 py-4 text-right font-mono">${fmtPrice(now.trading * scaleOf(m))}</td>
                    <td className="px-4 py-4 text-right font-mono"><Drift bps={now.deviation_bps} /></td>
                    <td className="px-4 py-4"><StateBadge state={now.state} /></td>
                    <td className="px-4 py-4 text-right font-mono">{Math.round(now.ema * 100)}</td>
                    <td className="px-4 py-4 text-ink-2"><span className="font-mono text-ink">{pct(hot.p, 0)}</span> {hot.label}</td>
                    <td className="px-4 py-4 text-right font-mono">{now.max_leverage.toFixed(1)}x</td>
                    <td className="px-4 py-4 text-right font-mono">{money(now.oi_cap)}</td>
                    <td className="px-4 py-4"><Spark values={hist.map((x) => x.ema)} className={STATE_TEXT[now.state]} width={110} height={26} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2 lg:hidden">
        {markets.map((m) => {
          const s = m.replay.on.samples;
          const now = s[Math.min(idx, s.length - 1)];
          const hist = s.slice(Math.max(0, idx - 60), idx + 1);
          const hot = hottest(now);
          return (
            <Link key={m.symbol} href={`/app/trade?m=${m.symbol}`} className="card group block p-5 transition-colors hover:border-line-2 animate-rise">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-3">
                    <h2 className="font-display text-xl font-semibold tracking-tight">{m.symbol}</h2>
                    <StateBadge state={now.state} />
                  </div>
                  <div className="mt-3 font-display text-3xl font-semibold num">${fmtPrice(now.trading * scaleOf(m))}</div>
                  <div className="mt-1 font-mono text-xs text-ink-3">
                    ref ${fmtPrice(now.reference * scaleOf(m))} · drift{" "}
                    <Drift bps={now.deviation_bps} />
                  </div>
                </div>
                <ScoreRing score={now.ema} state={now.state} size={104} />
              </div>
              <div className="mt-5 grid grid-cols-[auto_1fr_auto] items-end gap-5 border-t border-line pt-4">
                <div>
                  <div className="tag-plain mb-2">Surface</div>
                  <Heatmap surface={now.surface} compact />
                </div>
                <div className="min-w-0">
                  <div className="tag-plain">Hottest canary</div>
                  <div className="mt-1 truncate text-sm text-ink-2">{hot.label}</div>
                  <div className="font-mono text-sm">{pct(hot.p, 0)}</div>
                </div>
                <div className="text-right">
                  <div className="tag-plain">Max lev · OI cap</div>
                  <div className="mt-1 font-mono text-sm">{now.max_leverage.toFixed(1)}x · {money(now.oi_cap)}</div>
                  <Spark values={hist.map((x) => x.ema)} className={STATE_TEXT[now.state]} width={110} height={26} />
                </div>
              </div>
            </Link>
          );
        })}
      </div>
      {ready && <PriceSource className="mt-3" />}

      <div className="mt-10 grid gap-4 md:grid-cols-3">
        {[
          ["01", "Canaries price the feed", "Each market has YES/NO markets on drifts of 2%, 5% and 10% within 15 minutes, 1 hour and 4 hours, settled against an independent reference price."],
          ["02", "The surface drives limits", "A liquidity-weighted score over the surface, smoothed and rate-capped, moves leverage, open-interest caps and margin before the feed breaks."],
          ["03", "Hedge in one tap", "Traders and LPs buy the canary basket that covers their loss if the feed breaks. The insurance fund holds canaries too, so it grows when risk is real."],
        ].map(([n, t, d]) => (
          <Card key={n}>
            <div className="font-mono text-xs text-ink-3">{n}</div>
            <h3 className="mt-3 font-display text-lg font-semibold">{t}</h3>
            <p className="mt-2 text-sm leading-relaxed text-ink-2">{d}</p>
          </Card>
        ))}
      </div>
    </>
  );
}
