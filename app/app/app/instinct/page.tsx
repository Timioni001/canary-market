"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowRight, History } from "lucide-react";
import { useAccount } from "@/lib/account";
import { INDEXER_URL } from "@/lib/indexer";
import { useWallet } from "@/components/wallet";
import { useMarket } from "@/lib/live";
import { PageHead } from "@/components/shell";
import { Card, Chip, Heatmap, Stat, StateBadge } from "@/components/ui";
import { isReflex, voice } from "@/lib/reflexes";
import { TimeChart } from "@/components/lazy-chart";
import { ConfirmButton } from "@/components/confirm";
import { THRESHOLDS, HORIZONS, horizonLabel, thresholdLabel } from "@/lib/replay";
import { afterBuy, invCdf, money, pct, poolAt, priceOf, quoteBuy, sharesFor, type Side } from "@/lib/math";

const HEAD = (
  <PageHead tag="Instinct · SOL-PERP" title="What Canary senses." art="ascii">
    Instinct watches the SOL-PERP price feed. Signals price the chance of a bad price, the Canary Score sums them up and Reflexes set the limits you trade under.
  </PageHead>
);

export default function Instinct() {
  const m = useMarket("SOL-PERP");
  const { connected } = useWallet();
  const { buyCanary } = useAccount();
  const [pick, setPick] = useState(4);
  const [side, setSide] = useState<Side>("yes");
  const [amount, setAmount] = useState("250");
  const th = THRESHOLDS[Math.floor(pick / 3)], h = HORIZONS[pick % 3];

  const series = useMemo(() => {
    if (!m) return [];
    const hist = m.history.slice(-240);
    return [{ id: `c${pick}`, points: hist.map((s) => ({ t: s.t, v: s.surface[pick] })), color: "--ink", kind: "area" as const }];
  }, [m, pick]);

  // The heading renders before the data, so it paints first on slow phones.
  if (!m) return <>{HEAD}<div className="grid gap-4 lg:grid-cols-[0.9fr_1.1fr]" role="status" aria-busy="true" aria-label="Loading">{[0, 1].map((k) => <div key={k} className="h-[346px] animate-pulse rounded-[var(--radius-card)] bg-surface-2 motion-reduce:animate-none" />)}</div></>;
  const p = m.now.surface[pick];
  // Effective liquidity implied by the cell's depth (cost to move 5 points),
  // which is what the pm-AMM preview needs.
  const depth = m.now.depth[pick] || 1;
  const pool = poolAt(p, depthToL(p, depth));
  const coll = Number(amount) || 0;
  const shares = coll > 0 ? sharesFor(pool, side, coll) : 0;
  const after = afterBuy(pool, side, shares);
  const avg = shares > 0 ? coll / shares : 0;

  const payoutLine = shares > 0
    ? <>You pay <b>{money(coll)}</b>. If the feed {side === "yes" ? "drifts" : "stays within"} {thresholdLabel(th)} {side === "yes" ? "or more" : ""} in the next {horizonLabel(h)}, you receive <b className="text-ok">{money(shares)}</b>.</>
    : <>Enter an amount to see what you would receive.</>;

  const reflexes = [...m.events].filter(isReflex).reverse().slice(0, 6);
  const since = (t: number) => { const s = Math.max(0, Math.round(m.now.t - t)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`; };

  return (
    <>
      {HEAD}

      <div className="grid gap-4 lg:grid-cols-[0.9fr_1.1fr]">
        <Card title="Canary Score" right={<StateBadge state={m.now.state} live />}>
          <div className="flex items-end justify-between gap-4">
            <div className="font-display text-7xl font-semibold leading-none tracking-[-0.04em] num">{Math.round(m.now.ema * 100)}</div>
            <p className="pb-1 text-right font-mono text-xs leading-relaxed text-ink-3">0 is calm<br />80 halts new risk</p>
          </div>
          <div className="mt-6 grid grid-cols-2 gap-4 border-t border-line pt-4">
            <Stat label="Max leverage" value={`${m.now.max_leverage.toFixed(1)}x`} />
            <Stat label="Mode" value={m.now.reduce_only ? "Reduce-only" : "Open"} />
          </div>
        </Card>
        <Card title="Recent Reflexes" right={<Link href="/app/risk" className="text-xs text-ink-3 underline-offset-4 hover:text-ink hover:underline">Risk Feed</Link>}>
          {reflexes.length === 0 ? (
            <p className="text-sm text-ink-2">No Reflexes yet. Limits are at their normal settings.</p>
          ) : (
            <ul className="space-y-2.5">
              {reflexes.map((e, i) => (
                <li key={`${e.t}-${i}`} className="flex gap-3 text-sm">
                  <span className="w-10 shrink-0 font-mono text-xs leading-5 text-ink-3">{since(e.t)}</span>
                  <span className="text-ink-2">{voice(e)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="mt-4" title="Signals" right={<span className="tag-plain">tap a signal</span>}>
        <Heatmap surface={m.now.surface} depth={m.now.depth} onPick={setPick} picked={pick} />
      </Card>

      <div className="mt-4 grid gap-4 xl:grid-cols-[1.4fr_1fr]">
        <div className="space-y-4">
          <section className="card p-6" aria-labelledby="canary-q">
            <h2 id="canary-q" className="text-[15px] text-ink-2">SOL feed signal: will the price feed drift more than <b className="text-ink">{thresholdLabel(th)}</b> from the reference within <b className="text-ink">{horizonLabel(h)}</b>?</h2>
            <div className="mt-3 font-display text-6xl font-semibold tracking-tight text-ink">{Math.round(p * 100)}% chance</div>
            <p className="mt-1 text-sm text-ink-2">of a bad price on SOL-PERP {h <= 900 ? "within 15 minutes" : h <= 3600 ? "this hour" : "within 4 hours"}.</p>
            <div className="mt-1 font-mono text-sm text-ink-3">YES {(p * 100).toFixed(1)}¢ · NO {((1 - p) * 100).toFixed(1)}¢ · depth {money(depth)}</div>
            <div className="mt-5 grid gap-3 border-t border-line pt-4 text-sm leading-relaxed text-ink-2 sm:grid-cols-2">
              <p><b className="text-ink">Resolves YES</b> if the trading feed (Pyth) moves {thresholdLabel(th)} or more from the reference at any point in the window. Otherwise NO.</p>
              <p><b className="text-ink">Reference:</b> Switchboard On-Demand, an independent aggregate, never the feed it protects. A data gap with no breach settles void at 0.50.</p>
            </div>
          </section>
          <Card title="Chance over time" right={<span className="font-mono text-sm">{pct(p)}</span>}>
            <TimeChart series={series} height={220} percent />
          </Card>
          <details className="card p-5 text-sm text-ink-2">
            <summary className="cursor-pointer text-ink">Settlement details</summary>
            <ol className="mt-3 space-y-3 leading-relaxed">
              <li><b className="text-ink">Deterministic.</b> The oracle aggregator records every update's drift on-chain and keeps the running max per window. YES wins if that max crossed the threshold at any point.</li>
              <li><b className="text-ink">Permissionless.</b> Anyone can settle an expired window and is paid a keeper reward. One YES plus one NO always redeems for 1 USDC.</li>
              <li><b className="text-ink">Integrity.</b> The largest trade shrinks as the window closes, and trading freezes shortly before expiry.</li>
              <li><b className="text-ink">Consistent.</b> A bigger drift can never be more likely than a smaller one, and a longer window never less likely than a shorter one. Anyone can call <code className="font-mono text-ink">arb_rebalance</code> to trade violations back into line.</li>
            </ol>
          </details>
        </div>
        <div className="space-y-4">
          <Link href="/app/replay" className="card flex items-center justify-between gap-4 p-5 transition-colors hover:border-line-2">
            <span className="flex items-center gap-3">
              <History className="size-5 text-ink-3" aria-hidden />
              <span><span className="block font-medium">Replay Lab</span><span className="block text-sm text-ink-2">Rerun real feed failures with Instinct on and off.</span></span>
            </span>
            <ArrowRight className="size-4 text-ink-3" aria-hidden />
          </Link>
          <details className="card p-5">
            <summary className="cursor-pointer text-sm text-ink-2 hover:text-ink">Advanced: back your read on this signal</summary>
            <p className="mt-3 text-sm leading-relaxed text-ink-3">Signals are fully collateralized YES and NO contracts. Backing a read adds depth, which gives it more weight in the Canary Score.</p>
          <div className="mt-4">
            <div className="mb-4 flex items-center justify-between"><h2 className="tag">Back this signal</h2><Chip tone="info">{side}</Chip></div>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Outcome">
              {(["yes", "no"] as const).map((s) => (
                <button key={s} role="radio" aria-checked={side === s} onClick={() => setSide(s)} className={`h-14 rounded-xl px-4 text-left transition-colors ${side === s ? "bg-surface-3 ring-1 ring-ink" : "bg-surface-2 hover:bg-surface-3"}`}>
                  <div className="tag-plain">{s === "yes" ? "Yes, it breaks" : "No, it holds"}</div>
                  <div className="font-mono text-sm">{(priceOf(pool, s) * 100).toFixed(1)}¢</div>
                </button>
              ))}
            </div>
            <label className="mt-4 block">
              <span className="tag-plain">Spend (USDC)</span>
              <input className="field mt-1.5" name="spend" autoComplete="off" inputMode="decimal" placeholder="250…" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
            </label>
            <dl className="mt-4 space-y-1.5 border-t border-line pt-4 font-mono text-xs">
              <div className="flex justify-between"><dt className="text-ink-3">Shares</dt><dd>{shares.toFixed(2)}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-3">Avg price</dt><dd>{(avg * 100).toFixed(2)}¢</dd></div>
              <div className="flex justify-between"><dt className="text-ink-3">Price after</dt><dd>{(priceOf(after, side) * 100).toFixed(2)}¢</dd></div>
            </dl>
            <div className="mt-4">
              {connected || !INDEXER_URL
                ? <ConfirmButton
                    label={`Buy ${side.toUpperCase()}`}
                    payout={payoutLine}
                    disabled={coll <= 0}
                    onPreview={() => buyCanary({ market: m.symbol, question: `${m.symbol} feed signal: ${thresholdLabel(th)} drift within ${horizonLabel(h)}`, side, shares, cost: coll })}
                    done={{ title: `Bought ${shares.toFixed(0)} ${side.toUpperCase()}`, description: `Pays ${money(shares)} if it resolves ${side.toUpperCase()}. Simulation: nothing was sent on-chain.` }}
                  />
                : <><div className="rounded-xl border border-line bg-surface-2 p-3 text-sm">{payoutLine}</div><p className="mt-3 text-center text-sm text-ink-3">Connect a wallet (top right) to trade.</p></>}
            </div>
          </div>
          </details>
          <div className="grid grid-cols-2 gap-4">
            <Card><Stat label="Depth" value={money(depth)} sub="cost to move 5 points" /></Card>
            <Card><Stat label="Score weight" value={depth < 2000 ? "Low" : "Full"} sub={depth < 2000 ? "thin signals count less" : "deep enough to count"}  /></Card>
          </div>
        </div>
      </div>
    </>
  );
}

/** Invert depth (collateral to move YES +5 points) to pm-AMM liquidity L.
 * On the pm-AMM, reaching price q from u takes (invCdf(q) - u) * L shares and
 * the cost is linear in L, so L = depth / cost at L = 1. */
function depthToL(p: number, depth: number): number {
  const unit = poolAt(p, 1);
  const target = Math.min(0.999, p + 0.05);
  const cost1 = quoteBuy(unit, "yes", invCdf(target) - unit.u);
  return cost1 > 0 ? depth / cost1 : 1000;
}
