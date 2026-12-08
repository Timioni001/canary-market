"use client";

import Link from "next/link";
import { Suspense, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useWallet } from "@/components/wallet";
import { useMarket, type MarketView } from "@/lib/live";
import { PageHead } from "@/components/shell";
import { Card, StateBadge, Stat } from "@/components/ui";
import { TimeChart } from "@/components/lazy-chart";
import { explain, whyChanged } from "@/lib/explain";
import { ConfirmButton } from "@/components/confirm";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui-kit/tooltip";
import { CircleHelp } from "lucide-react";
import { money } from "@/lib/math";
import { INDEXER_URL } from "@/lib/indexer";
import { useAccount } from "@/lib/account";
import { toast } from "sonner";
import { PriceSource } from "@/components/price-source";
import { MarketPicker } from "@/components/market-picker";
import { priceDecimals } from "@/lib/format";
import { useMode } from "@/lib/mode";
import { SimpleTrade } from "@/components/simple-trade";

const px = (v: number) => v.toFixed(priceDecimals(v));

type OrderType = "limit" | "market" | "post-only" | "ioc";


function book(mid: number, seed: number) {
  const rnd = (k: number) => {
    const x = Math.sin(seed * 9301 + k * 49297) * 233280;
    return x - Math.floor(x);
  };
  const tick = mid * 0.0002;
  const asks = Array.from({ length: 10 }, (_, k) => ({ px: mid + tick * (k + 1), sz: 20 + rnd(k) * 180 }));
  const bids = Array.from({ length: 10 }, (_, k) => ({ px: mid - tick * (k + 1), sz: 20 + rnd(k + 50) * 180 }));
  return { asks, bids };
}

function OrderBook({ m }: { m: MarketView }) {
  const mid = m.now.trading * m.scale;
  const { asks, bids } = useMemo(() => book(mid, Math.round(m.now.t)), [mid, m.now.t]);
  const max = Math.max(...asks.map((a) => a.sz), ...bids.map((b) => b.sz));
  const fmt = (v: number) => (v >= 1000 ? v.toFixed(1) : v >= 10 ? v.toFixed(3) : v >= 1 ? v.toFixed(5) : v.toFixed(priceDecimals(v) + 1));
  const Row = ({ px, sz, side }: { px: number; sz: number; side: "ask" | "bid" }) => (
    <div className="relative grid grid-cols-2 px-2 py-[3px] font-mono text-xs">
      <div className={`absolute inset-y-0 right-0 ${side === "ask" ? "bg-err-bg" : "bg-ok-bg"}`} style={{ width: `${(sz / max) * 100}%` }} />
      <span className={`relative ${side === "ask" ? "text-err" : "text-ok"}`}>{fmt(px)}</span>
      <span className="relative text-right text-ink-2">{sz.toFixed(1)}</span>
    </div>
  );
  return (
    <Card title="Order book" right={<span className="tag-plain" title="Book levels are generated around the mark until devnet programs are live">simulated depth</span>}>
      <div className="grid grid-cols-2 px-2 pb-1 tag-plain"><span>Price</span><span className="text-right">Size</span></div>
      {[...asks].reverse().map((a, k) => <Row key={`a${k}`} {...a} side="ask" />)}
      <div className="my-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-y border-line px-2 py-2">
        <span className="font-display text-lg font-semibold num">{fmt(mid)}</span>
        <span className="ml-auto text-right font-mono text-[11px] text-ink-3">mark · ref {fmt(m.now.reference * m.scale)}</span>
      </div>
      {bids.map((b, k) => <Row key={`b${k}`} {...b} side="bid" />)}
    </Card>
  );
}

function OrderEntry({ m }: { m: MarketView }) {
  const { connected } = useWallet();
  const { open, account } = useAccount();
  const first = !account.history.some((h) => h.kind === "open");
  const [side, setSide] = useState<"long" | "short">("long");
  const [type, setType] = useState<OrderType>("market");
  const [size, setSize] = useState("1000");
  const [lev, setLev] = useState(5);
  const [reduceOnly, setReduceOnly] = useState(false);
  const maxLev = m.now.max_leverage;
  const effLev = Math.min(lev, maxLev);
  const notional = Number(size) || 0;
  const im = (notional / effLev) * m.now.margin_mult;
  const blocked = m.now.reduce_only && !reduceOnly;
  const mark = m.now.trading * m.scale;
  // Maintenance margin is half of initial, so the position is liquidated after
  // roughly half its initial margin is lost.
  const liqMove = 1 / (2 * effLev) * m.now.margin_mult;
  const payout = notional > 0
    ? <>You open a <b>{money(notional)}</b> {side} at <b>{effLev.toFixed(1)}x</b>, posting <b>{money(im)}</b> margin. A {(liqMove * 100).toFixed(1)}% move {side === "long" ? "down" : "up"} on both the feed and the reference would liquidate it.</>
    : <>Enter a size to see your margin and liquidation distance.</>;
  return (
    <Card title="Order entry" right={m.now.reduce_only ? <span className="state state-3">Reduce-only</span> : <span className="tag-plain">max {maxLev.toFixed(1)}x</span>}>
      <div className="grid grid-cols-2 gap-2">
        {(["long", "short"] as const).map((s) => (
          <button key={s} onClick={() => setSide(s)} aria-pressed={side === s} className={`h-10 rounded-xl text-sm font-semibold capitalize transition-colors ${side === s ? (s === "long" ? "bg-ok text-bg" : "bg-err text-bg") : "bg-surface-2 text-ink-2 hover:text-ink"}`}>
            {s}
          </button>
        ))}
      </div>
      <div className="seg mt-4 w-full justify-between" role="group" aria-label="Order type">
        {(["market", "limit", "post-only", "ioc"] as OrderType[]).map((t) => (
          <button key={t} aria-pressed={type === t} onClick={() => setType(t)} className="uppercase">{t}</button>
        ))}
      </div>
      <label className="mt-4 block">
        <span className="tag-plain">Size (USDC notional)</span>
        <input className="field mt-1.5" name="size" autoComplete="off" inputMode="decimal" placeholder="1000…" value={size} onChange={(e) => setSize(e.target.value.replace(/[^0-9.]/g, ""))} />
      </label>
      <label className="mt-4 block">
        <span className="flex justify-between tag-plain"><span>Leverage</span><span className="text-ink">{effLev.toFixed(1)}x</span></span>
        <input type="range" min={1} max={20} step={0.5} value={lev} onChange={(e) => setLev(Number(e.target.value))} className="mt-2 w-full accent-[var(--color-ink)]" aria-label="Leverage" />
        <div className="relative mt-1 h-1 rounded-full bg-surface-3">
          <div className="absolute inset-y-0 left-0 rounded-full bg-warn" style={{ width: `${(maxLev / 20) * 100}%` }} />
        </div>
        {lev > maxLev && <p className="mt-2 text-xs text-warn">Capped at the live limit of {maxLev.toFixed(1)}x.</p>}
      </label>
      <label className="mt-4 flex items-center gap-2 text-sm text-ink-2">
        <input type="checkbox" checked={reduceOnly} onChange={(e) => setReduceOnly(e.target.checked)} className="accent-[var(--color-ink)]" /> Reduce-only
      </label>
      <dl className="mt-4 space-y-1.5 border-t border-line pt-4 font-mono text-xs">
        <div className="flex justify-between"><dt className="text-ink-3">Initial margin</dt><dd>{money(im)}</dd></div>
        <div className="flex justify-between"><dt className="text-ink-3">Margin multiplier</dt><dd>{m.now.margin_mult.toFixed(2)}x</dd></div>
        <div className="flex justify-between"><dt className="text-ink-3">Fee (5 bps)</dt><dd>{money(notional * 0.0005)}</dd></div>
      </dl>
      <div className="mt-5">
        {connected || !INDEXER_URL ? (
          <ConfirmButton
            label={blocked ? "Market is reduce-only" : `${connected ? "Place" : "Paper trade:"} ${type} ${side}`}
            disabled={blocked || notional <= 0}
            payout={payout}
            onPreview={() => open({ market: m.symbol, side, size: notional, entry: mark, lev: effLev })}
            done={{
              title: `Paper ${side} opened`,
              description: `${money(notional)} ${m.symbol} at ${effLev.toFixed(1)}x. Simulation: nothing was sent on-chain.`,
              next: first ? { label: "Protect it", href: `/app/protect?m=${m.symbol}` } : undefined,
            }}
          />
        ) : (
          <>
            <div className="rounded-xl border border-line bg-surface-2 p-3 text-sm leading-relaxed">{payout}</div>
            <p className="mt-3 text-center text-sm text-ink-3">Connect a wallet (top right) to trade on devnet.</p>
          </>
        )}
      </div>
    </Card>
  );
}

/** Three layers: the headline limit, a one-line reason, then the full detail. */
function LimitsPanel({ m }: { m: MarketView }) {
  const why = whyChanged(m.history);
  return (
    <Card title="Live limits" right={<Link href="/app/instinct" className="tag-plain hover:text-ink">set by Reflexes · Instinct</Link>}>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <StateBadge state={m.now.state} />
        <div><span className="font-display text-3xl font-semibold num">{m.now.max_leverage.toFixed(1)}x</span> <span className="text-sm text-ink-3">max leverage</span></div>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" className="inline-flex min-h-11 items-center gap-1.5 text-sm text-ink-2 underline decoration-dotted underline-offset-4 hover:text-ink">
              <CircleHelp className="size-4" aria-hidden /> Why did this change?
            </button>
          </TooltipTrigger>
          <TooltipContent className="max-w-xs text-sm leading-relaxed">
            {why ? why.text : "Reflexes have not changed any limit in this session. The market is at its normal settings."}
          </TooltipContent>
        </Tooltip>
      </div>
      <div className="mt-5 grid grid-cols-2 gap-5 border-t border-line pt-4 md:grid-cols-4">
        <Stat label="Max leverage" value={`${m.now.max_leverage.toFixed(1)}x`} />
        <Stat label="OI cap" value={money(m.now.oi_cap)} />
        <Stat label="Margin mult" value={`${m.now.margin_mult.toFixed(2)}x`} />
        <Stat label="Mode" value={m.now.reduce_only ? "Reduce-only" : "Open"} />
      </div>
      <details className="mt-4 border-t border-line pt-4 text-sm">
        <summary className="cursor-pointer text-ink-2 hover:text-ink">How Reflexes decided</summary>
        <ul className="mt-3 space-y-2 leading-relaxed text-ink-2">
          {explain(m.now).map((l) => <li key={l} className="flex gap-2"><span className="mt-2 size-1 shrink-0 rounded-full bg-ink-3" aria-hidden />{l}</li>)}
        </ul>
        <p className="mt-3 font-mono text-xs text-ink-3">score {Math.round(m.now.score * 100)} · smoothed {Math.round(m.now.ema * 100)} · enters Elevated at 25, Critical at 50, Halted at 80; exits at 18, 40, 65</p>
      </details>
    </Card>
  );
}

const DESC = "Mark price tracks the trading feed. The grey line is the independent reference the Signals settle against.";

/** Shown until the market data arrives. The header text is static, so it is in the HTML and paints first. */
function TradeSkeleton() {
  const block = "animate-pulse rounded-[var(--radius-card)] bg-surface-2 motion-reduce:animate-none";
  return (
    <div role="status" aria-busy="true" aria-label="Loading market">
      <PageHead tag="Trade" title="Perpetuals">{DESC}</PageHead>
      <div className="grid gap-4 xl:grid-cols-[1fr_300px_320px]">
        <div className={`h-[400px] ${block}`} />
        <div className={`hidden h-[400px] xl:block ${block}`} />
        <div className={`h-[400px] ${block}`} />
      </div>
    </div>
  );
}

function TradeInner() {
  const q = useSearchParams();
  const m = useMarket(q.get("m") ?? "SOL-PERP");
  const { account, close } = useAccount();
  const { mode, ready } = useMode();
  const paper = account.positions.filter((p) => p.market === (m?.symbol ?? ""));
  const series = useMemo(() => {
    if (!m) return [];
    const h = m.history.slice(-240);
    const precision = priceDecimals(m.now.trading * m.scale);
    return [
      { id: "ref", points: h.map((s) => ({ t: s.t, v: s.reference * m.scale })), color: "--ink-3", width: 1 as const, dashed: true, lastValue: false, precision },
      { id: "trd", points: h.map((s) => ({ t: s.t, v: s.trading * m.scale })), color: "--ink", width: 2 as const, precision },
    ];
  }, [m]);
  if (!m || !ready) return <TradeSkeleton />;
  if (mode === "simple") return <SimpleTrade m={m} />;
  const mark = m.now.trading * m.scale;
  return (
    <>
      <PageHead tag={`Trade · ${m.symbol}`} title={`$${mark >= 100 ? mark.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : mark.toFixed(priceDecimals(mark))}`} right={<MarketPicker current={m.symbol} />}>
        {DESC}
      </PageHead>
      <div className="grid gap-4 xl:grid-cols-[1fr_300px_320px]">
        <div className="order-1 space-y-4 xl:order-none">
          <Card title="Trading feed vs reference" right={<StateBadge state={m.now.state} live />}>
            <div className="-mt-1 mb-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-ink-2">
              <span className="inline-flex items-center gap-2"><span className="h-0.5 w-5 rounded-full bg-ink" aria-hidden />Trading feed <span className="font-mono text-ink">{px(mark)}</span></span>
              <span className="inline-flex items-center gap-2"><span className="w-5 border-t border-dashed border-ink-3" aria-hidden />Reference <span className="font-mono text-ink">{px(m.now.reference * m.scale)}</span></span>
              <PriceSource symbol={m.symbol} className="sm:ml-auto" />
            </div>
            <TimeChart series={series} height={320} />
          </Card>
          <LimitsPanel m={m} />
          <Card title="Positions">
            <table className="w-full text-left font-mono text-xs">
              <thead className="tag-plain"><tr className="[&>th]:pb-2 [&>th]:font-normal"><th scope="col">Side</th><th scope="col">Notional</th><th scope="col">Entry</th><th scope="col">Lev</th><th scope="col" className="text-right">uPnL</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {paper.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-ink-3">No open positions in {m.symbol}. Place an order to see live margin.</td></tr>}
                {paper.map((p) => {
                  const pnl = (p.side === "long" ? 1 : -1) * p.size * (mark / p.entry - 1);
                  return (
                    <tr key={p.id} className="border-t border-line">
                      <td className={`py-2 capitalize ${p.side === "long" ? "text-ok" : "text-err"}`}>{p.side}</td>
                      <td>{money(p.size)}</td><td>{p.entry >= 1 ? p.entry.toFixed(3) : p.entry.toFixed(priceDecimals(p.entry))}</td><td>{p.lev.toFixed(1)}x</td>
                      <td className={`text-right ${pnl >= 0 ? "text-ok" : "text-err"}`}>{pnl >= 0 ? "+" : ""}{money(pnl)}</td>
                      <td className="text-right"><button type="button" onClick={() => { const r = close(p.id, mark); toast.success("Position closed", { description: `Realized ${r >= 0 ? "+" : ""}${money(r)}.` }); }} className="rounded-full border border-line px-3 py-1 text-[11px] text-ink-2 hover:border-ink hover:text-ink">Close</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        </div>
        <div className="order-3 xl:order-none"><OrderBook m={m} /></div>
        <div className="order-2 xl:order-none"><OrderEntry m={m} /></div>
      </div>
    </>
  );
}

export default function Trade() {
  return (
    <Suspense fallback={<TradeSkeleton />}>
      <TradeInner />
    </Suspense>
  );
}
