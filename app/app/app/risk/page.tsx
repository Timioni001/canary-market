"use client";

import Link from "next/link";
import { isReflex, voice } from "@/lib/reflexes";
import { useMemo, useState } from "react";
import { SYMBOLS, useMarket } from "@/lib/live";
import { PageHead } from "@/components/shell";
import { Card, Chip, StateBadge, STATE_ICON, type Tone } from "@/components/ui";
import { TimeChart } from "@/components/lazy-chart";
import { clock } from "@/lib/math";
import { useChainLive, useRows, fp } from "@/lib/indexer";
import { ArrowUpRight } from "lucide-react";
import dynamic from "next/dynamic";
import { ProofCard, ProofLink, useRiskProofs } from "@/components/zk";

interface LimitRow { sig: string; ix: number; slot: string; ts: string | null; field: string; old_value: string | null; new_value: string | null; state: number | null }

const FIELD: Record<string, string> = { max_leverage: "Max leverage", oi_cap: "OI cap", account_cap: "Account cap", margin_mult: "Margin multiplier", reduce_only: "Reduce-only", state: "Risk state" };
const STATE_NAMES = ["Normal", "Elevated", "Critical", "Halted"];

/** Each on-chain limit change, in Reflexes language. */
function describe(r: LimitRow): string {
  const f = (FIELD[r.field] ?? r.field).toLowerCase();
  if (r.field === "state") {
    const up = Number(r.new_value) > Number(r.old_value);
    return `Reflexes ${up ? "raised" : "lowered"} the risk state from ${STATE_NAMES[Number(r.old_value)] ?? r.old_value} to ${STATE_NAMES[Number(r.new_value)] ?? r.new_value}.`;
  }
  if (r.field === "reduce_only") return Number(r.new_value) ? "Reflexes made the market reduce-only." : "Reflexes lifted reduce-only.";
  const v = (x: string | null) => (x == null ? "?" : r.field === "max_leverage" || r.field === "margin_mult" ? `${fp(x).toFixed(2)}x` : `$${Math.round(fp(x)).toLocaleString("en-US")}`);
  // Lower leverage or caps are tighter; a higher margin multiplier is tighter.
  const down = r.old_value != null && r.new_value != null && fp(r.new_value) < fp(r.old_value);
  const tighter = r.field === "margin_mult" ? !down : down;
  return `Reflexes ${tighter ? "tightened" : "eased"} ${f} to ${v(r.new_value)} (was ${v(r.old_value)}).`;
}

// The Receipts tab reads and verifies liquidation receipts; its code loads when the tab opens.
const ReceiptsTab = dynamic(() => import("@/components/receipts").then((x) => x.ReceiptsTab), { ssr: false });

const txUrl = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

// Timeline markers: grayscale, weight follows importance (alerts and state changes darkest).
const DOT: Record<string, string> = { state: "bg-ink", attack: "bg-ink", limit: "bg-ink-2", protection: "bg-ink-2", settlement: "bg-ink-3", trade: "bg-ink-3" };

const KIND: Record<string, { tone: Tone; label: string }> = {
  state: { tone: "info", label: "Reflex" },
  limit: { tone: "muted", label: "Reflex" },
  settlement: { tone: "muted", label: "Signal" },
  protection: { tone: "muted", label: "Shield" },
  attack: { tone: "info", label: "Alert" },
  trade: { tone: "muted", label: "Trade" },
};

const LEGEND = [
  { name: "Normal", range: "below 25" },
  { name: "Elevated", range: "25 to 50" },
  { name: "Critical", range: "50 to 80" },
  { name: "Halted", range: "80 and above" },
];

export default function RiskFeed() {
  const [sym, setSym] = useState("SOL-PERP");
  const [filter, setFilter] = useState<string>("all");
  const [tab, setTab] = useState<"timeline" | "receipts">("timeline");
  const [more, setMore] = useState(false);
  const m = useMarket(sym);
  const { doc, source } = useChainLive();
  const riskKey = doc?.markets.find((x) => x.symbol === sym)?.risk?.key ?? doc?.markets[0]?.risk?.key;
  const chainRows = useRows<LimitRow>("/risk/feed", { risk_market: riskKey, limit: "60" }, "limit_changes");
  const proofs = useRiskProofs();
  const series = useMemo(() => {
    if (!m) return [];
    return [
      { id: "raw", points: m.history.map((s) => ({ t: s.t, v: s.score })), color: "--ink-3", width: 1 as const, dashed: true },
      { id: "ema", points: m.history.map((s) => ({ t: s.t, v: s.ema })), color: "--ink", width: 2 as const },
      { id: "lev", points: m.history.map((s) => ({ t: s.t, v: s.max_leverage / 20 })), color: "--ink-2", width: 1 as const, dashed: true },
    ];
  }, [m]);
  // Header, legend and card frames paint at once; only data panels wait.
  const events = m ? [...m.events].reverse().filter((e) => filter === "all" || e.kind === filter) : [];
  const block = (h: string) => <div className={`${h} animate-pulse rounded bg-surface-3 motion-reduce:animate-none`} aria-hidden />;
  return (
    <>
      <PageHead tag="Risk Feed" title="Every decision, in public." right={<div className="max-w-full overflow-x-auto"><div className="seg">{SYMBOLS.map((x) => <button key={x} aria-pressed={sym === x} onClick={() => setSym(x)}>{x}</button>)}</div></div>}>
        The score, every state transition and every limit change are emitted as on-chain events and streamed here. Nothing about the risk engine is hidden.
      </PageHead>
      <Card title="Feed risk score" right={<div className="flex items-center gap-3"><span className="hidden font-mono text-[11px] text-ink-3 md:inline">raw · smoothed · max leverage / 20</span>{m ? <StateBadge state={m.now.state} live /> : block("h-6 w-20")}</div>}>
        {m ? <TimeChart series={series} height={300} percent /> : <div role="status" aria-label="Loading the score chart">{block("h-[300px] w-full")}</div>}
        <ul className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4" aria-label="Risk states by score">
          {LEGEND.map((l, i) => {
            const Icon = STATE_ICON[i];
            return (
              <li key={l.name} className="flex items-center gap-2 text-xs text-ink-2">
                <span className={`state state-${i} !px-1.5`} aria-hidden><Icon className="size-3" strokeWidth={2.2} /></span>
                <span><span className="font-medium text-ink">{l.name}</span> <span className="font-mono text-ink-3">{l.range}</span></span>
              </li>
            );
          })}
        </ul>
        <p className="mt-3 text-xs text-ink-3">Entering a state takes 2 confirmed updates above its level; leaving takes 6 below a lower exit level. That gap is the hysteresis that stops short spikes from whipsawing traders.</p>
      </Card>
      <ProofCard />
      <Card className="mt-4" title={<div className="seg" role="tablist" aria-label="Risk feed views"><button role="tab" aria-selected={tab === "timeline"} onClick={() => setTab("timeline")}>Timeline</button><button role="tab" aria-selected={tab === "receipts"} onClick={() => setTab("receipts")}>Receipts</button></div>} right={<span className="tag-plain">{tab === "receipts" ? "liquidations, both prices" : source === "chain" ? "from the indexer" : "simulation"}</span>}>
        {tab === "receipts" ? <ReceiptsTab /> : <>
        {source !== "chain" && <div className="-mx-1 mb-4 overflow-x-auto px-1"><div className="seg" role="group" aria-label="Filter events">{["all", "state", "limit", "protection", "settlement"].map((f) => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}</div></div>}
        {source === "chain" ? (
          <ol className="relative ml-2 border-l border-line">
            {chainRows.isLoading && Array.from({ length: 4 }, (_, k) => <li key={k} className="ml-6 py-3"><div className="h-5 animate-pulse rounded bg-surface-3 motion-reduce:animate-none" /></li>)}
            {chainRows.data?.length === 0 && <li className="ml-6 py-6 text-sm text-ink-3">No Reflexes yet. Limits only move when the Signal odds move.</li>}
            {chainRows.data?.map((r) => (
              <li key={`${r.sig}-${r.ix}`} className="relative ml-6 py-3">
                <span className={`absolute -left-[31px] top-4 size-2.5 rounded-full ring-4 ring-bg ${r.field === "state" ? "bg-ink" : "bg-ink-3"}`} aria-hidden />
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-mono text-xs text-ink-3">{r.ts ? new Date(r.ts).toLocaleTimeString() : `slot ${r.slot}`}</span>
                  {r.state != null && <StateBadge state={r.state} />}
                </div>
                <p className="mt-1 text-sm text-ink-2">{describe(r)} <Link href="/app/instinct" className="whitespace-nowrap text-ink-3 underline underline-offset-4 hover:text-ink">See Instinct</Link></p>
                <a href={txUrl(r.sig)} target="_blank" rel="noreferrer" className="mt-1 inline-flex min-h-8 items-center gap-1 font-mono text-xs text-ink-3 hover:text-ink">View transaction {r.sig.slice(0, 8)}… <ArrowUpRight className="size-3" aria-hidden /></a>
                <ProofLink slot={r.slot} proofs={proofs.data} />
              </li>
            ))}
          </ol>
        ) : (
          <>
            <p className="mb-3 text-xs text-ink-3">Simulation: these events come from the replay engine, so they have no transactions to link. On devnet each entry links to its transaction.</p>
            <ol className="relative ml-2 border-l border-line">
              {!m && Array.from({ length: 4 }, (_, k) => <li key={k} className="ml-6 py-3">{block("h-5")}</li>)}
              {m && events.length === 0 && <li className="ml-6 py-6 text-sm text-ink-3">No events yet. They appear as the score moves.</li>}
              {events.slice(0, more ? 60 : 20).map((e, k) => (
                <li key={k} className="relative ml-6 py-3">
                  <span className={`absolute -left-[31px] top-4 size-2.5 rounded-full ring-4 ring-bg ${DOT[e.kind] ?? "bg-ink-3"}`} aria-hidden />
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-xs text-ink-3">{clock(e.t)}</span>
                    <Chip tone={KIND[e.kind]?.tone ?? "muted"}>{KIND[e.kind]?.label ?? e.kind}</Chip>
                  </div>
                  <p className="mt-1 text-sm text-ink-2">{voice(e)}{isReflex(e) && <> <Link href="/app/instinct" className="whitespace-nowrap text-ink-3 underline underline-offset-4 hover:text-ink">See Instinct</Link></>}</p>
                </li>
              ))}
            </ol>
            {!more && events.length > 20 && <button type="button" onClick={() => setMore(true)} className="mt-2 inline-flex min-h-10 items-center rounded-full border border-line px-4 text-sm text-ink-2 hover:text-ink">Show more events</button>}
          </>
        )}
        </>}
      </Card>
    </>
  );
}
