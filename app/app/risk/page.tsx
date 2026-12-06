"use client";

import { useMemo, useState } from "react";
import { useLive, useMarket } from "@/lib/live";
import { PageHead } from "@/components/shell";
import { Card, Chip, StateBadge, type Tone } from "@/components/ui";
import { TimeChart } from "@/components/chart";
import { clock } from "@/lib/math";

const KIND: Record<string, { tone: Tone; label: string }> = {
  state: { tone: "warn", label: "State" },
  limit: { tone: "info", label: "Limit" },
  settlement: { tone: "muted", label: "Settle" },
  protection: { tone: "ok", label: "Protect" },
  attack: { tone: "err", label: "Alert" },
  trade: { tone: "muted", label: "Trade" },
};

export default function RiskFeed() {
  const { markets } = useLive();
  const [sym, setSym] = useState("SOL-PERP");
  const [filter, setFilter] = useState<string>("all");
  const m = useMarket(sym);
  const series = useMemo(() => {
    if (!m) return [];
    return [
      { id: "raw", points: m.history.map((s) => ({ t: s.t, v: s.score })), color: "#f87171", width: 1 as const },
      { id: "ema", points: m.history.map((s) => ({ t: s.t, v: s.ema })), color: "#f4f4f5", width: 2 as const },
      { id: "lev", points: m.history.map((s) => ({ t: s.t, v: s.max_leverage / 20 })), color: "#8aa4ff", width: 1 as const, dashed: true },
    ];
  }, [m]);
  if (!m) return null;
  const events = [...m.events].reverse().filter((e) => filter === "all" || e.kind === filter);
  return (
    <>
      <PageHead tag="Risk Feed" title="Every decision, in public." right={<div className="seg">{markets.map((x) => <button key={x.symbol} aria-pressed={sym === x.symbol} onClick={() => setSym(x.symbol)}>{x.symbol}</button>)}</div>}>
        The score, every state transition and every limit change are emitted as on-chain events and streamed here. Nothing about the risk engine is hidden.
      </PageHead>
      <Card title="Feed risk score" right={<div className="flex items-center gap-3"><span className="hidden font-mono text-[11px] text-ink-3 md:inline">raw · smoothed · max leverage / 20</span><StateBadge state={m.now.state} live /></div>}>
        <TimeChart series={series} height={300} percent />
        <div className="mt-3 grid grid-cols-4 gap-2 font-mono text-[11px] text-ink-3">
          <div><span className="text-ok">●</span> Normal · &lt; 25</div>
          <div><span className="text-warn">●</span> Elevated · 25 to 50</div>
          <div><span className="text-err">●</span> Critical · 50 to 80</div>
          <div><span className="text-halt">●</span> Halted · 80+</div>
        </div>
        <p className="mt-3 text-xs text-ink-3">Entering a state takes 2 confirmed updates above its level; leaving takes 6 below a lower exit level. That gap is the hysteresis that stops short spikes from whipsawing traders.</p>
      </Card>
      <Card className="mt-4" title="Timeline" right={<div className="seg">{["all", "state", "limit", "protection", "settlement"].map((f) => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}</div>}>
        <ol className="divide-y divide-line">
          {events.length === 0 && <li className="py-6 text-center text-sm text-ink-3">Nothing yet.</li>}
          {events.slice(0, 60).map((e, k) => (
            <li key={k} className="flex items-start gap-4 py-3">
              <span className="w-12 shrink-0 font-mono text-xs text-ink-3">{clock(e.t)}</span>
              <Chip tone={KIND[e.kind]?.tone ?? "muted"}>{KIND[e.kind]?.label ?? e.kind}</Chip>
              <span className="text-sm text-ink-2">{e.text}</span>
            </li>
          ))}
        </ol>
      </Card>
    </>
  );
}
