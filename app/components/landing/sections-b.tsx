"use client";

import { useEffect, useMemo, useState } from "react";
import { Bird, Radar, SlidersHorizontal } from "lucide-react";
import { useMarket } from "@/lib/live";
import { loadReplay, HORIZONS, THRESHOLDS, horizonLabel, thresholdLabel, type Replay } from "@/lib/replay";
import { optimizeHedge, perpLossCurve, money, pct } from "@/lib/math";
import { STATE_FILL, STATE_ICON, StateBadge, heat } from "@/components/ui";
import { TimeChart } from "@/components/lazy-chart";
import { Switch } from "@/components/ui-kit/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui-kit/tabs";
import { Section } from "./sections-a";

// From canary_math::controller::ControllerParams::default_perp.
export const LADDER = [
  { name: "Normal", score: "below 25", effect: "Up to 20x leverage. Full position and open interest limits." },
  { name: "Elevated", score: "25 to 50", effect: "Leverage steps down toward 8x. Limits shrink to 60%. Margin rises up to 1.25x." },
  { name: "Critical", score: "50 to 80", effect: "Leverage steps down toward 3x. Limits shrink to 30%. Liquidations need extra confirmation." },
  { name: "Halted", score: "above 80", effect: "Reduce only. You can close or shrink positions but not open new risk." },
];

/** Step 1 visual: a fanned stack of canary cards, darkest on top. */
function CanaryStack() {
  const cards = [
    { q: "> 10% in 4h", p: "4%", bg: "bg-surface-3 text-ink", rot: "-rotate-3", x: "translate-x-3" },
    { q: "> 5% in 1h", p: "26%", bg: "bg-line-2 text-ink", rot: "rotate-2", x: "-translate-x-2" },
    { q: "> 2% in 1h", p: "37%", bg: "bg-ink-3 text-bg", rot: "-rotate-1", x: "translate-x-1" },
    { q: "> 2% in 15m", p: "6%", bg: "bg-ink text-bg", rot: "rotate-2", x: "-translate-x-1" },
  ];
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center px-8">
      {cards.map((c, k) => (
        <div key={c.q} className={`-mt-6 first:mt-0 w-full max-w-[260px] rounded-2xl px-4 py-3 shadow-[0_6px_20px_rgb(0_0_0/0.12)] ${c.bg} ${c.rot} ${c.x}`} style={{ zIndex: k }}>
          <div className="flex items-baseline justify-between">
            <span className="font-display text-lg font-semibold">{c.p}</span>
            <span className="font-mono text-[10px] uppercase tracking-wider opacity-80">YES</span>
          </div>
          <div className="font-mono text-[11px] opacity-80">{c.q}</div>
        </div>
      ))}
    </div>
  );
}

/** Step 2 visual: surface cells feeding one score. */
function ScoreVisual() {
  const cells = [0.06, 0.37, 0.65, 0.01, 0.03, 0.26, 0.01, 0.02, 0.04];
  return (
    <div className="absolute inset-0 flex items-center justify-center gap-6 px-6">
      <div className="grid grid-cols-3 gap-1.5">
        {cells.map((p, k) => <div key={k} className="size-9 rounded-lg border border-line" style={{ background: heat(p) }} />)}
      </div>
      <svg width="40" height="12" viewBox="0 0 40 12" className="text-ink-3"><path d="M0 6h34m-5-5 6 5-6 5" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
      <div className="grid size-24 place-items-center rounded-full border-[6px] border-ink bg-bg text-center">
        <div><div className="font-display text-2xl font-semibold leading-none">31</div><div className="mt-1 font-mono text-[9px] uppercase tracking-wider text-ink-3">score</div></div>
      </div>
    </div>
  );
}

/** Step 3 visual: max leverage stepping down through the states. */
function LeverageSteps() {
  const bars = [20, 18, 15, 12, 8, 6, 3, 2];
  return (
    <div className="absolute inset-x-6 bottom-6 top-8 flex items-end gap-2">
      {bars.map((v, k) => (
        <div key={k} className="flex flex-1 flex-col items-center gap-1.5">
          <span className="font-mono text-[10px] text-ink-3">{v}x</span>
          <div className={`w-full rounded-md ${k < 2 ? "bg-line-2" : k < 5 ? "bg-ink-3" : "bg-ink"}`} style={{ height: `${v * 6}px` }} />
        </div>
      ))}
    </div>
  );
}

export function HowItWorks() {
  const steps = [
    { icon: Bird, title: "Canaries price feed risk.", body: "Each perp market has a grid of canaries. Each asks whether the price feed will drift beyond a threshold within a time window, for example 5% within one hour." },
    { icon: Radar, title: "The risk engine reads the surface.", body: "Canary odds across all thresholds and windows form a live risk surface. The engine turns it into one feed risk score, weighted by liquidity depth so thin markets carry little weight." },
    { icon: SlidersHorizontal, title: "Limits adjust automatically.", body: "As the score rises, max leverage and position limits tighten through four states. Changes are smoothed and rate capped so traders are never whipsawed." },
  ];
  return (
    <Section id="how" eyebrow="How it works" title="Let the market price the risk.| Let the exchange act on it.">
      <ol className="grid gap-5 md:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title} className="card overflow-hidden">
            <div className="relative h-52 overflow-hidden border-b border-line bg-surface-2" aria-hidden>
              {i === 0 ? <CanaryStack /> : i === 1 ? <ScoreVisual /> : <LeverageSteps />}
            </div>
            <div className="p-6">
              <div className="flex items-center justify-between">
                <s.icon className="size-5 text-ink" aria-hidden strokeWidth={1.7} />
                <span className="font-mono text-xs text-ink-3">0{i + 1}</span>
              </div>
              <h3 className="mt-4 font-display text-xl font-semibold">{s.title}</h3>
              <p className="mt-2 text-[15px] leading-relaxed text-ink-2">{s.body}</p>
            </div>
          </li>
        ))}
      </ol>
      <div className="mt-8 grid gap-px overflow-hidden rounded-[var(--radius-card)] border border-line bg-line md:grid-cols-4" role="list" aria-label="Risk states">
        {LADDER.map((l, i) => {
          const Icon = STATE_ICON[i];
          return (
            <div key={l.name} role="listitem" className="bg-surface p-5">
              <div className={`mb-4 h-1 rounded-full ${STATE_FILL[i]}`} aria-hidden />
              <div className="flex items-center gap-2 font-semibold"><Icon className="size-4" aria-hidden />{l.name}</div>
              <div className="mt-1 font-mono text-[11px] text-ink-3">risk score {l.score}</div>
              <p className="mt-3 text-sm leading-relaxed text-ink-2">{l.effect}</p>
            </div>
          );
        })}
      </div>
      <div className="mt-8 grid gap-4 md:grid-cols-2">
        <div className="card p-6">
          <h3 className="font-display text-lg font-semibold">No liquidation on a bad price</h3>
          <p className="mt-2 text-[15px] leading-relaxed text-ink-2">A position is liquidated only if it is underwater at both the trading feed and the independent reference price. If the trading feed drifts 7%, positions that are healthy at the reference are not liquidated. Only genuinely unhealthy positions go through the liquidation waterfall.</p>
        </div>
        <div className="card p-6">
          <h3 className="font-display text-lg font-semibold">Reference failover</h3>
          <p className="mt-2 text-[15px] leading-relaxed text-ink-2">When the trading feed moves too far from the independent reference, the exchange prices margin, orders and liquidations from the reference until the two agree again.</p>
        </div>
      </div>
    </Section>
  );
}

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
