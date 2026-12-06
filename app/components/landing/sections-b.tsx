"use client";

import { useEffect, useMemo, useState } from "react";
import { useMarket } from "@/lib/live";
import { loadReplay, HORIZONS, THRESHOLDS, horizonLabel, thresholdLabel, type Replay } from "@/lib/replay";
import { optimizeHedge, perpLossCurve, money, pct } from "@/lib/math";
import { StateBadge, heat } from "@/components/ui";
import { TimeChart } from "@/components/lazy-chart";
import { Switch } from "@/components/ui-kit/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui-kit/tabs";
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

function useHedge(notional: number, leverage: number, surface: number[], horizon = 1) {
  return useMemo(() => {
    const equity = notional / leverage;
    const thresholds = THRESHOLDS;
    const prices = thresholds.map((_, i) => Math.max(0.005, surface[i * 3 + horizon] ?? 0.05));
    const worst = 1_500;
    const scen = perpLossCurve(notional, equity, 0.05, 0.01, [0, ...thresholds, worst]);
    const plan = optimizeHedge(scen, thresholds.map((t, i) => ({ thresholdBps: t, price: prices[i] })), 0.8, worst);
    const loss = scen[2].loss; // loss at a 5% adverse drift
    return { plan, loss, prices, equity };
  }, [notional, leverage, surface, horizon]);
}

export function ProtectCalc() {
  const m = useMarket("SOL-PERP");
  const [size, setSize] = useState(20_000);
  const [lev, setLev] = useState(10);
  const [side, setSide] = useState<"long" | "short">("long");
  const [lp, setLp] = useState(50_000);
  const surface = m?.now.surface ?? [];
  const t = useHedge(size, lev, surface);
  const v = useHedge(lp * 4, 4, surface); // LP vault: counterparty to ~4x its size in open interest
  const payout = (pl: typeof t.plan) => pl.shares.reduce((a, b) => a + b, 0);
  const picked = (pl: typeof t.plan) => pl.shares.map((s, i) => ({ s, i })).filter((x) => x.s > 0.01);

  const Result = ({ h, label }: { h: typeof t; label: string }) => (
    <div className="rounded-2xl border border-line-2 bg-surface-3 p-6" aria-live="polite">
      <p className="text-lg">If this feed breaks, {label} lose about <span className="font-semibold">{money(h.loss)}</span>.</p>
      <p className="mt-1 text-lg">Cover it for <span className="font-semibold text-ink">{money(h.plan.cost)}</span>.</p>
      <p className="mt-4 text-sm leading-relaxed text-ink-2">You pay {money(h.plan.cost)}. If the feed drifts beyond 5% in the next hour, you receive {money(payout(h.plan))}.</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {picked(h.plan).map(({ s, i }) => (
          <span key={i} className="rounded-full border border-line-2 px-3 py-1 font-mono text-xs">{thresholdLabel(THRESHOLDS[i])} in 1h · {Math.round(s)} shares @ {pct(h.prices[i], 0)}</span>
        ))}
      </div>
    </div>
  );

  return (
    <Section id="protect" eyebrow="Protection" title="Every position carries risk you cannot control.| Cover it in one tap." intro="The optimizer picks the cheapest set of canaries that pays out when your position would be hurt by a broken feed. The program re-checks the coverage on-chain.">
      <Tabs defaultValue="trader" className="card p-6">
        <TabsList aria-label="Who is buying protection">
          <TabsTrigger value="trader">Traders</TabsTrigger>
          <TabsTrigger value="lp">Liquidity providers</TabsTrigger>
        </TabsList>
        <TabsContent value="trader" className="mt-6 grid gap-6 lg:grid-cols-2">
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm text-ink-2">Market
                <select className="field mt-1.5" defaultValue="SOL-PERP" aria-label="Market"><option>SOL-PERP</option></select>
              </label>
              <fieldset className="text-sm text-ink-2"><legend>Side</legend>
                <div className="seg mt-1.5 w-full">
                  {(["long", "short"] as const).map((x) => <button key={x} type="button" aria-pressed={side === x} onClick={() => setSide(x)} className="flex-1 capitalize">{x}</button>)}
                </div>
              </fieldset>
            </div>
            <label className="block text-sm text-ink-2">Position size (USD)
              <input className="field mt-1.5" type="number" min={100} step={100} value={size} onChange={(e) => setSize(Math.max(100, Number(e.target.value) || 100))} />
            </label>
            <label className="block text-sm text-ink-2">Leverage: <span className="font-mono text-ink">{lev}x</span>
              <input className="mt-2 w-full accent-[var(--color-ink)]" type="range" min={1} max={20} value={lev} onChange={(e) => setLev(Number(e.target.value))} />
            </label>
            <p className="text-xs text-ink-3">A broken feed costs you even when it cannot liquidate you: limits tighten, margin rises and fills can land at distorted prices. Margin used: {money(t.equity)}.</p>
          </div>
          <Result h={t} label="you" />
        </TabsContent>
        <TabsContent value="lp" className="mt-6 grid gap-6 lg:grid-cols-2">
          <div className="space-y-5">
            <label className="block text-sm text-ink-2">Vault deposit (USD)
              <input className="field mt-1.5" type="number" min={1000} step={1000} value={lp} onChange={(e) => setLp(Math.max(1000, Number(e.target.value) || 1000))} />
            </label>
            <p className="text-sm leading-relaxed text-ink-2">Protect your vault position. The vault takes the other side of traders, so a broken feed shows up as vault losses. The vault also auto-buys protection from its own budget when risk rises.</p>
          </div>
          <Result h={v} label="your vault share could" />
        </TabsContent>
      </Tabs>
    </Section>
  );
}
