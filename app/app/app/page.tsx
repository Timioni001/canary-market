"use client";

import Link from "next/link";
import { useLive } from "@/lib/live";
import { PageHead } from "@/components/shell";
import { Card, Heatmap, ScoreRing, Spark, StateBadge, Empty } from "@/components/ui";
import { money, pct } from "@/lib/math";
import { hottest } from "@/lib/explain";

function fmtPrice(v: number) {
  return v >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 0 }) : v >= 10 ? v.toFixed(2) : v.toFixed(4);
}

export default function Markets() {
  const { markets, idx, ready } = useLive();
  return (
    <>
      <PageHead tag="Markets" title="Perps that price their own oracle risk.">
        Every market is paired with canaries: prediction markets on whether its price feed drifts away from the real market. Their odds set leverage, caps and liquidation rules live.
      </PageHead>

      {!ready && <Empty>Loading markets…</Empty>}

      <div className="grid gap-4 md:grid-cols-2">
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
                  <div className="mt-3 font-display text-3xl font-semibold num">${fmtPrice(now.trading * m.scale)}</div>
                  <div className="mt-1 font-mono text-xs text-ink-3">
                    ref ${fmtPrice(now.reference * m.scale)} · drift{" "}
                    <span className={Math.abs(now.deviation_bps) > 100 ? "text-err" : "text-ink-2"}>{(now.deviation_bps / 100).toFixed(2)}%</span>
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
                  <Spark values={hist.map((x) => x.ema)} tone={now.state >= 2 ? "err" : now.state === 1 ? "warn" : "ok"} width={110} height={26} />
                </div>
              </div>
            </Link>
          );
        })}
      </div>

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
