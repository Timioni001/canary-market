"use client";

import { useEffect, useMemo, useState } from "react";
import { useMarket } from "@/lib/live";
import { loadReplay, HORIZONS, THRESHOLDS, horizonLabel, thresholdLabel, type Replay } from "@/lib/replay";
import { money } from "@/lib/math";
import { StateBadge, heat } from "@/components/ui";
import { TimeChart } from "@/components/lazy-chart";
import { Switch } from "@/components/ui-kit/switch";
import { Section } from "./section";

export function SurfaceExplorer() {
  const m = useMarket("SOL-PERP");
  const [pick, setPick] = useState(4);
  if (!m) return null;
  const s = m.now;
  const th = THRESHOLDS[Math.floor(pick / 3)], h = HORIZONS[pick % 3];
  const p = s.surface[pick], depth = s.depth[pick];
  return (
    <Section eyebrow="Risk surface" title="Every cell| is a live market." intro="Together they show how the market sees feed risk right now. Pick a cell to see the canary behind it.">
      <div className="grid gap-6 lg:grid-cols-[1.3fr_1fr]">
        <div className="card min-w-0 p-4 md:p-5">
          <div className="grid grid-cols-[auto_repeat(3,1fr)] gap-2" role="group" aria-label="Canary odds: drift threshold by time window">
            <div />
            {HORIZONS.map((x) => <div key={x} className="tag-plain pb-1 text-center">within {horizonLabel(x)}</div>)}
            {THRESHOLDS.map((t, i) => (
              <div key={t} className="contents">
                <div className="tag-plain flex items-center pr-1 md:pr-2"><span className="hidden md:inline">drift &gt;&nbsp;</span>{thresholdLabel(t)}</div>
                {HORIZONS.map((_, j) => {
                  const k = i * 3 + j;
                  return (
                    <button key={k} onClick={() => setPick(k)} onMouseEnter={() => setPick(k)} aria-pressed={pick === k}
                      className={`min-w-0 rounded-xl border px-2 py-4 text-left transition-colors md:px-3 md:py-5 ${pick === k ? "border-ink" : "border-transparent hover:border-line-2"}`} style={{ background: heat(s.surface[k]) }}>
                      <div className="font-display text-lg font-semibold num md:text-2xl">{(s.surface[k] * 100).toFixed(1)}%</div>
                      <div className="font-mono text-[10px] text-ink">depth ${Math.round(s.depth[k] / 1000)}k</div>
                      <span className="sr-only">chance of a {thresholdLabel(t)} drift within {horizonLabel(HORIZONS[j])}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
        <div className="card flex min-w-0 flex-col p-6" aria-live="polite">
          <div className="tag-plain">Selected canary</div>
          <h3 className="mt-2 font-display text-2xl font-semibold">Will SOL-PERP's feed drift more than {thresholdLabel(th)} within {horizonLabel(h)}?</h3>
          <div className="mt-4 font-display text-5xl font-semibold text-ink">{Math.round(p * 100)}% chance</div>
          <div className="mt-1 font-mono text-sm text-ink-3">YES ${p.toFixed(3)} · NO ${(1 - p).toFixed(3)} · depth {money(depth, 0)}</div>
          <p className="mt-4 text-sm leading-relaxed text-ink-2"><span className="text-ink">Settlement:</span> YES if the trading feed moves {thresholdLabel(th)} or more away from the independent reference at any point in the window. Otherwise NO. If no breach was recorded and the feed had a data gap longer than the limit, the canary is void and pays 0.50 per share.</p>
          <div className="mt-auto border-t border-line pt-4 text-sm text-ink-2">
            <div className="flex items-center justify-between"><span>Feed risk score</span><span className="font-mono text-ink">{Math.round(s.ema * 100)}</span></div>
            <div className="mt-1 flex items-center justify-between"><span>State</span><StateBadge state={s.state} /></div>
            <div className="mt-1 flex items-center justify-between"><span>Max leverage</span><span className="font-mono text-ink">{s.max_leverage.toFixed(1)}x</span></div>
            <p className="mt-3 text-xs text-ink-3">Thin cells count less: the score weights each cell by the liquidity behind its price.</p>
          </div>
        </div>
      </div>
    </Section>
  );
}

export function ReplaySection() {
  const [r, setR] = useState<Replay | null>(null);
  const [on, setOn] = useState(true);
  useEffect(() => { loadReplay("bad-print").then(setR).catch(console.error); }, []);
  const run = r ? (on ? r.on : r.off) : null;
  const charts = useMemo(() => {
    if (!r || !run) return null;
    return [
      { id: "ref", points: run.samples.map((x) => ({ t: x.t, v: x.reference })), color: "--ink-3", width: 1 as const, dashed: true },
      { id: "trd", points: run.samples.map((x) => ({ t: x.t, v: x.trading })), color: "--ink", width: 2 as const },
    ];
  }, [r, run]);
  const rows = r ? [
    ["Bad debt", money(r.off.summary.bad_debt), money(r.on.summary.bad_debt)],
    ["False liquidations", String(r.off.summary.false_liquidations), String(r.on.summary.false_liquidations)],
    ["Vault drawdown", money(r.off.summary.vault_drawdown), money(r.on.summary.vault_drawdown)],
  ] : [];
  return (
    <Section eyebrow="Replay" title="The same incident,| with and without Canary Markets." intro={r?.summary}>
      <div className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <label className="flex items-center gap-3 text-sm">
            <span className={on ? "text-ink-3" : "text-ink"}>Canary Markets off</span>
            <Switch checked={on} onCheckedChange={setOn} aria-label="Toggle Canary Markets" />
            <span className={on ? "text-ink" : "text-ink-3"}>on</span>
          </label>
          <span className="font-mono text-[11px] text-ink-3">Simulation based on historical incident patterns.</span>
        </div>
        <div className="mt-5" role="img" aria-label="Trading feed and reference price during the incident">
          {charts ? <TimeChart series={charts} height={240} /> : <div className="h-[240px] animate-pulse rounded-xl bg-surface-2" />}
        </div>
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          {rows.map(([label, off, onV]) => (
            <div key={label} className="rounded-xl border border-line p-4">
              <div className="tag-plain">{label}</div>
              <div className="mt-2 font-display text-3xl font-semibold">{on ? onV : off}</div>
              <div className="mt-1 text-xs text-ink-3">{on ? `${off} without Canary Markets` : `${onV} with Canary Markets`}</div>
            </div>
          ))}
        </div>
        <p className="mt-5 text-sm leading-relaxed text-ink-2">With Canary Markets on, positions that are healthy at the reference price are not liquidated, however far the trading feed drifts. Only genuinely unhealthy positions go through the liquidation waterfall.</p>
      </div>
    </Section>
  );
}
