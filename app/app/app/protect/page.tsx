"use client";

import { Suspense, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useAccount } from "@/lib/account";
import { INDEXER_URL } from "@/lib/indexer";
import { useWallet } from "@/components/wallet";
import { useMarket } from "@/lib/live";
import { PageHead } from "@/components/shell";
import { Card, Chip, Stat, PageSkeleton } from "@/components/ui";
import { THRESHOLDS, thresholdLabel } from "@/lib/replay";
import { ConfirmButton } from "@/components/confirm";
import { DevnetShield } from "@/components/devnet-shield";
import { money, optimizeHedge, perpLossCurve, pct } from "@/lib/math";

const DRIFTS = [0, 200, 500, 750, 1000, 2000];

export default function Protect() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ProtectInner />
    </Suspense>
  );
}

function ProtectInner() {
  const q = useSearchParams();
  const { account, protect } = useAccount();
  // Start from the user's latest position in this market, if any.
  const symbol = q.get("m") ?? account.positions[0]?.market ?? "SOL-PERP";
  const held = account.positions.find((p) => p.market === symbol);
  const m = useMarket(symbol);
  const { connected } = useWallet();
  const [equity, setEquity] = useState(() => (held ? Math.max(1000, Math.round(held.margin / 1000) * 1000) : 20_000));
  const [lev, setLev] = useState(() => (held ? Math.max(1, Math.round(held.lev)) : 10));
  const [cover, setCover] = useState(0.8);
  const [horizon, setHorizon] = useState(1); // index into HORIZONS: 1h default
  const [done, setDone] = useState(false);

  const plan = useMemo(() => {
    if (!m) return null;
    const offers = THRESHOLDS.map((th, i) => ({ thresholdBps: th, price: Math.max(0.002, m.now.surface[i * 3 + horizon]) }));
    const curve = perpLossCurve(equity * lev, equity, 0.03, 0.01, DRIFTS);
    return { plan: optimizeHedge(curve, offers, cover, 2000), offers, curve };
  }, [m, equity, lev, cover, horizon]);

  if (!m || !plan) return <PageSkeleton />;
  const { plan: p, offers } = plan;
  const maxPay = p.shares.reduce((a, b) => a + b, 0);
  const payout = p.cost > 0
    ? <>You pay <b>{money(p.cost, 0)}</b> once. If the feed drifts 10% or more from the reference within {["15 minutes", "1 hour", "4 hours"][horizon]}, you receive up to <b className="text-ok">{money(maxPay, 0)}</b>. If it stays calm, the Signals settle NO and you receive nothing.</>
    : <>At these settings there is nothing to cover.</>;
  return (
    <>
      <PageHead tag="Protect" title="One tap against a broken feed." art="halftone">
        {held ? <>Using your {money(held.size)} {symbol} {held.side}. </> : <>Tell us your position. </>}The optimizer prices your loss if the {symbol} feed breaks, then finds the cheapest Signal basket that covers your chosen share of it.
      </PageHead>
      <DevnetShield symbol={symbol} />
      <div className="grid gap-4 lg:grid-cols-[1fr_1.2fr]">
        <Card title="Your position">
          <label className="block">
            <span className="flex justify-between tag-plain"><span>Margin</span><span className="text-ink">{money(equity)}</span></span>
            <input type="range" min={1000} max={200000} step={1000} value={equity} onChange={(e) => setEquity(Number(e.target.value))} className="mt-2 w-full accent-[var(--color-ink)]" aria-label="Margin" />
          </label>
          <label className="mt-5 block">
            <span className="flex justify-between tag-plain"><span>Leverage (long)</span><span className="text-ink">{lev}x</span></span>
            <input type="range" min={1} max={20} value={lev} onChange={(e) => setLev(Number(e.target.value))} className="mt-2 w-full accent-[var(--color-ink)]" aria-label="Leverage" />
          </label>
          <label className="mt-5 block">
            <span className="flex justify-between tag-plain"><span>Cover</span><span className="text-ink">{Math.round(cover * 100)}% of the loss</span></span>
            <input type="range" min={0.1} max={1} step={0.05} value={cover} onChange={(e) => setCover(Number(e.target.value))} className="mt-2 w-full accent-[var(--color-ink)]" aria-label="Coverage" />
          </label>
          <div className="mt-5">
            <span className="tag-plain">Window</span>
            <div className="seg mt-2" role="group" aria-label="Window">
              {["15m", "1h", "4h"].map((l, i) => <button key={l} aria-pressed={horizon === i} onClick={() => setHorizon(i)}>{l}</button>)}
            </div>
          </div>
          <div className="mt-6 border-t border-line pt-5">
            <div className="tag-plain">Loss if the feed drifts against you</div>
            <div className="mt-3 flex items-end gap-2" aria-label="Loss curve">
              {plan.curve.slice(1).map((s) => (
                <div key={s.driftBps} className="flex-1 text-center">
                  <div className="mx-auto w-full rounded-t-md bg-err/70" style={{ height: `${8 + (s.loss / equity) * 90}px` }} />
                  <div className="mt-1.5 font-mono text-[10px] text-ink-3">{s.driftBps / 100}%</div>
                  <div className="font-mono text-[10px]">{money(s.loss, 0)}</div>
                </div>
              ))}
            </div>
          </div>
        </Card>

        <Card className="relative overflow-hidden" title="Your hedge" right={<Chip tone="info">optimizer</Chip>}>
          <div className="dot-grid pointer-events-none absolute inset-0 opacity-50" />
          <div className="relative">
            <p className="font-display text-3xl font-semibold leading-tight tracking-tight md:text-4xl">
              If this feed breaks you lose about <span className="text-err">{money(p.worstLoss, 0)}</span>.<br />
              Cover {Math.round(cover * 100)}% of it for <span className="text-ok">{money(p.cost, 0)}</span>.
            </p>
            <div className="mt-6 grid grid-cols-3 gap-4">
              <Stat label="Cost" value={money(p.cost, 0)} sub={pct(p.cost / equity) + " of margin"} />
              <Stat label="Expected loss" value={money(p.expectedLoss, 0)} sub="at Signal odds" />
              <Stat label="Max payout" value={money(p.shares.reduce((a, b) => a + b, 0), 0)} sub="if drift > 10%" />
            </div>
            <table className="mt-6 w-full text-left font-mono text-xs">
              <thead className="tag-plain"><tr><th className="pb-2">Signal</th><th>Odds</th><th>Shares</th><th className="text-right">Cost</th></tr></thead>
              <tbody>
                {offers.map((o, k) => (
                  <tr key={o.thresholdBps} className="border-t border-line">
                    <td className="py-2.5">YES · drift &gt; {thresholdLabel(o.thresholdBps)} · {["15m", "1h", "4h"][horizon]}</td>
                    <td>{pct(o.price)}</td>
                    <td>{p.shares[k].toFixed(0)}</td>
                    <td className="text-right">{money(p.shares[k] * o.price)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-4 text-xs leading-relaxed text-ink-3">
              The basket is a staircase: each Signal pays in every drift above its threshold, so the optimizer buys each step of your loss at the cheapest threshold that still covers it. The program re-checks every coverage constraint and executes atomically with a max-cost bound.
            </p>
            <div className="mt-5">
              {connected || !INDEXER_URL ? (
                <ConfirmButton
                  label={done ? "Protect again" : `Protect for ${money(p.cost, 0)}`}
                  disabled={p.cost <= 0}
                  payout={payout}
                  onPreview={() => {
                    const r = protect({ market: symbol, cost: p.cost, maxPayout: maxPay, cover, window: ["15 minutes", "1 hour", "4 hours"][horizon] });
                    if (r.ok) setDone(true);
                    return r;
                  }}
                  done={{ title: "Protected", description: `Pays up to ${money(maxPay, 0)} if the ${symbol} feed breaks. Simulation: nothing was sent on-chain.`, next: { label: "View portfolio", href: "/app/portfolio" } }}
                />
              ) : (
                <>
                  <div className="rounded-xl border border-line bg-surface-2 p-3 text-sm leading-relaxed">{payout}</div>
                  <p className="mt-3 text-center text-sm text-ink-3">Connect a wallet (top right) to protect.</p>
                </>
              )}
            </div>
          </div>
        </Card>
      </div>
    </>
  );
}
