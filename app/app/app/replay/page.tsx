"use client";

import { voice } from "@/lib/reflexes";
import { useEffect, useMemo, useState } from "react";
import { PageHead } from "@/components/shell";
import { Card, Chip, StateBadge } from "@/components/ui";
import { TimeChart } from "@/components/lazy-chart";
import { loadReplay, type Replay, type Summary } from "@/lib/replay";
import { clock, money } from "@/lib/math";

interface Meta { id: string; title: string; summary: string }

const ROWS: { key: string; label: string; get: (s: Summary) => number; fmt: (v: number) => string }[] = [
  { key: "bd", label: "Bad debt", get: (s) => s.bad_debt, fmt: (v) => money(v) },
  { key: "atk", label: "Attacker profit", get: (s) => Math.max(0, s.attacker_profit), fmt: (v) => money(v) },
  { key: "fl", label: "False liquidations (accounts)", get: (s) => s.false_liquidations, fmt: (v) => v.toFixed(0) },
  { key: "fll", label: "Trader losses from false liquidations", get: (s) => s.false_liquidation_losses, fmt: (v) => money(v) },
  { key: "dd", label: "Vault drawdown", get: (s) => s.vault_drawdown, fmt: (v) => money(v) },
  { key: "liq", label: "Accounts liquidated", get: (s) => s.liquidations, fmt: (v) => v.toFixed(0) },
];

export default function ReplayLab() {
  const [index, setIndex] = useState<Meta[]>([]);
  const [id, setId] = useState("thin-pump");
  const [r, setR] = useState<Replay | null>(null);
  const [pos, setPos] = useState(1);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    fetch("/replays/index.json").then((x) => x.json()).then(setIndex).catch(console.error);
  }, []);
  useEffect(() => {
    setR(null);
    loadReplay(id).then((x) => {
      setR(x);
      setPos(x.on.samples.length - 1);
    });
  }, [id]);
  useEffect(() => {
    if (!playing || !r) return;
    const h = setInterval(() => setPos((p) => (p + 1 >= r.on.samples.length ? (setPlaying(false), p) : p + 1)), 60);
    return () => clearInterval(h);
  }, [playing, r]);

  const charts = useMemo(() => {
    if (!r) return null;
    const on = r.on.samples.slice(0, pos + 1), off = r.off.samples.slice(0, pos + 1);
    return {
      price: [
        { id: "ref", points: on.map((s) => ({ t: s.t, v: s.reference })), color: "--ink-3", width: 1 as const, dashed: true },
        { id: "trd", points: on.map((s) => ({ t: s.t, v: s.trading })), color: "--ink", width: 2 as const },
      ],
      vault: [
        { id: "off", points: off.map((s) => ({ t: s.t, v: s.vault_equity })), color: "--ink-3", width: 2 as const, dashed: true },
        { id: "on", points: on.map((s) => ({ t: s.t, v: s.vault_equity })), color: "--ink", width: 2 as const },
      ],
      liq: [
        { id: "offl", points: off.map((s) => ({ t: s.t, v: s.false_liquidations })), color: "--ink-3", width: 2 as const, dashed: true },
        { id: "onl", points: on.map((s) => ({ t: s.t, v: s.false_liquidations })), color: "--ink", width: 2 as const },
      ],
      score: [
        { id: "ema", points: on.map((s) => ({ t: s.t, v: s.ema })), color: "--ink", width: 2 as const },
        { id: "lev", points: on.map((s) => ({ t: s.t, v: s.max_leverage / 20 })), color: "--ink-2", width: 1 as const, dashed: true },
      ],
    };
  }, [r, pos]);

  const now = r?.on.samples[pos];
  const events = r ? r.on.events.filter((e) => e.t <= (now?.t ?? 0) && e.kind !== "settlement").slice(-10).reverse() : [];

  return (
    <>
      <PageHead tag="Replay Lab" title="Same incident. Instinct off, then on.">
        Price paths modeled on real oracle incidents, run through the full protocol logic twice from the same seed. Green is Instinct on; red is the same exchange without it.
      </PageHead>
      <div className="mb-4 flex flex-wrap gap-2">
        {index.map((x) => (
          <button key={x.id} onClick={() => setId(x.id)} aria-pressed={id === x.id} className={`rounded-full border px-4 py-2 text-sm transition-colors ${id === x.id ? "border-ink bg-surface-3 text-ink" : "border-line text-ink-2 hover:border-line-2"}`}>
            {x.title}
          </button>
        ))}
      </div>
      {!r || !charts || !now ? (
        <div className="card h-96 animate-pulse" />
      ) : (
        <>
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <p className="max-w-2xl text-sm leading-relaxed text-ink-2">{r.summary}</p>
              <div className="flex items-center gap-3">
                <StateBadge state={now.state} />
                <span className="font-mono text-xs text-ink-3">t {clock(now.t)} · incident at {clock(r.incident_start)}</span>
                <button className="pill-line h-9" onClick={() => { if (pos >= r.on.samples.length - 1) setPos(0); setPlaying(!playing); }}>{playing ? "Pause" : "Play"}</button>
              </div>
            </div>
            <input type="range" min={0} max={r.on.samples.length - 1} value={pos} onChange={(e) => { setPlaying(false); setPos(Number(e.target.value)); }} className="mt-4 w-full accent-[var(--color-ink)]" aria-label="Scrub replay" />
          </Card>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Card title="Trading feed vs reference"><TimeChart series={charts.price} height={220} /></Card>
            <Card title="Risk score and max leverage (on)"><TimeChart series={charts.score} height={220} percent /></Card>
            <Card title="Vault equity at the reference price" right={<span className="font-mono text-[11px]"><span className="text-ink-3">dashed: off</span> · <span className="text-ink">solid: on</span></span>}><TimeChart series={charts.vault} height={220} /></Card>
            <Card title="False liquidations (accounts)" right={<span className="font-mono text-[11px]"><span className="text-ink-3">dashed: off</span> · <span className="text-ink">solid: on</span></span>}><TimeChart series={charts.liq} height={220} /></Card>
          </div>
          <div className="mt-4 grid gap-4 lg:grid-cols-[1.2fr_1fr]">
            <Card title="Outcome">
              <table className="w-full text-left text-sm">
                <thead className="tag-plain"><tr><th className="pb-2 font-normal">Metric</th><th className="font-normal text-err">Instinct off</th><th className="font-normal text-ok">Instinct on</th></tr></thead>
                <tbody>
                  {ROWS.map((row) => {
                    const a = row.get(r.off.summary), b = row.get(r.on.summary);
                    return (
                      <tr key={row.key} className="border-t border-line">
                        <td className="py-2.5 text-ink-2">{row.label}</td>
                        <td className="font-mono">{row.fmt(a)}</td>
                        <td className="font-mono">{row.fmt(b)} {a > 0 && b < a && <span className="ml-1 text-xs text-ok">−{Math.round((1 - b / a) * 100)}%</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="mt-4 text-xs leading-relaxed text-ink-3">Full-run totals. Vault drawdown is measured at the reference price (economic loss). A false liquidation is an account liquidated on the trading feed while healthy at the reference price. With Instinct on, positions healthy at the reference are never liquidated; only genuinely unhealthy positions go through the waterfall.</p>
            </Card>
            <Card title="What happened (on)">
              <ol className="space-y-2.5">
                {events.map((e, k) => (
                  <li key={k} className="flex gap-3 text-sm">
                    <span className="w-12 shrink-0 font-mono text-xs text-ink-3">{clock(e.t)}</span>
                    <span className="text-ink-2">{e.kind === "attack" ? <Chip tone="err">alert</Chip> : null} {voice(e)}</span>
                  </li>
                ))}
              </ol>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
