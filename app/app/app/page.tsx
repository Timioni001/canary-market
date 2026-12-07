"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { sampleIndex, useLive } from "@/lib/live";
import { PageHead } from "@/components/shell";
import { Card, Spark, StateBadge, STATE_TEXT } from "@/components/ui";
import { Search, TriangleAlert } from "lucide-react";
import { FirstTradeGuide } from "@/components/onboarding";
import { money, pct } from "@/lib/math";
import { hottest } from "@/lib/explain";
import { PriceSource } from "@/components/price-source";
import { matches } from "@/lib/catalog";
import { fmtPrice } from "@/lib/format";

/** Rows shown before "Show more", so a long catalog stays quick to render. */
const PAGE = 30;
/** Short lists need no search. */
const SEARCH_FROM = 13;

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
  const { catalog, idx, ready, scaleOf } = useLive();
  const [typed, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const searchable = catalog.length >= SEARCH_FROM;
  const query = searchable ? typed : "";
  const found = useMemo(() => catalog.filter((m) => matches(m, query)), [catalog, query]);
  const rows = found.slice(0, limit).map((m) => {
    const s = m.replay.on.samples;
    const i = sampleIndex(m, idx);
    return { m, now: s[i], hist: s.slice(Math.max(0, i - 60), i + 1), scale: scaleOf(m) };
  });
  return (
    <>
      <PageHead tag="Markets" title="Perps that price their own oracle risk.">
        Every market is paired with canaries: prediction markets on whether its price feed drifts away from the real market. Their odds set leverage, caps and liquidation rules live.
      </PageHead>
      {/* The guide appears with the list, so it never pushes the loading skeleton down. */}
      {ready && <FirstTradeGuide />}

      {!ready && (
        <div className="space-y-4" role="status" aria-busy="true" aria-label="Loading markets">
          <div className="h-11 w-full max-w-xs animate-pulse rounded-xl bg-surface-2 motion-reduce:animate-none" />
          <div className="h-96 animate-pulse rounded-[var(--radius-card)] bg-surface-2 motion-reduce:animate-none" />
        </div>
      )}

      {ready && (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            {searchable && (
              <label className="relative w-full sm:max-w-xs">
                <span className="sr-only">Search markets</span>
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
                <input type="search" className="field pl-9 font-sans" placeholder={`Search ${catalog.length} markets`} value={typed}
                  onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }} autoComplete="off" spellCheck={false} />
              </label>
            )}
            <span className="font-mono text-xs text-ink-3" aria-live="polite">{query ? `${found.length} of ${catalog.length}` : `${catalog.length} markets`}</span>
          </div>

          {found.length === 0 && (
            <div className="card px-5 py-10 text-center text-sm text-ink-2">No market matches &ldquo;{query.trim()}&rdquo;. Try a ticker like SOL or a name like Bitcoin.</div>
          )}

          {found.length > 0 && (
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
                  {rows.map(({ m, now, hist, scale }) => {
                    const hot = hottest(now);
                    return (
                      <tr key={m.symbol} className="border-b border-line last:border-0 hover:bg-surface-2">
                        <th scope="row" className="px-4 py-3 text-left font-normal">
                          <Link href={`/app/trade?m=${m.symbol}`} className="block hover:text-ink">
                            <span className="block font-display font-semibold">{m.symbol}</span>
                            <span className="block max-w-[160px] truncate text-xs text-ink-3">{m.name}</span>
                          </Link>
                        </th>
                        <td className="px-4 py-3 text-right font-mono">${fmtPrice(now.trading * scale)}</td>
                        <td className="px-4 py-3 text-right font-mono"><Drift bps={now.deviation_bps} /></td>
                        <td className="px-4 py-3"><StateBadge state={now.state} /></td>
                        <td className="px-4 py-3 text-right font-mono">{Math.round(now.ema * 100)}</td>
                        <td className="px-4 py-3 text-ink-2"><span className="font-mono text-ink">{pct(hot.p, 0)}</span> {hot.label}</td>
                        <td className="px-4 py-3 text-right font-mono">{now.max_leverage.toFixed(1)}x</td>
                        <td className="px-4 py-3 text-right font-mono">{money(now.oi_cap)}</td>
                        <td className="px-4 py-3"><Spark values={hist.map((x) => x.ema)} className={STATE_TEXT[now.state]} width={110} height={26} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {found.length > 0 && (
            <ul className="card divide-y divide-line lg:hidden" aria-label="Markets">
              {rows.map(({ m, now, scale }) => (
                <li key={m.symbol}>
                  <Link href={`/app/trade?m=${m.symbol}`} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 px-4 py-3.5 transition-colors hover:bg-surface-2">
                    <span className="min-w-0">
                      <span className="block font-display font-semibold">{m.symbol}</span>
                      <span className="block truncate text-xs text-ink-3">{m.name}</span>
                    </span>
                    <StateBadge state={now.state} />
                    <span className="min-w-[88px] text-right">
                      <span className="block font-mono text-sm">${fmtPrice(now.trading * scale)}</span>
                      <span className="block font-mono text-xs"><Drift bps={now.deviation_bps} /></span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}

          {found.length > limit && (
            <div className="mt-4 flex justify-center">
              <button type="button" className="pill-line" onClick={() => setLimit((l) => l + 40)}>Show more · {found.length - limit} left</button>
            </div>
          )}
          <PriceSource className="mt-3" />
        </>
      )}

      {/* Shown with the list, so the list never pushes it down. */}
      {ready && <div className="mt-10 grid gap-4 md:grid-cols-3">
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
      </div>}
    </>
  );
}
