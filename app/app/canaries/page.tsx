"use client";

import { useMemo, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { useMarket } from "@/lib/live";
import { PageHead } from "@/components/shell";
import { Card, Chip, Heatmap, Stat } from "@/components/ui";
import { TimeChart } from "@/components/chart";
import { THRESHOLDS, HORIZONS, horizonLabel, thresholdLabel } from "@/lib/replay";
import { afterBuy, invCdf, money, pct, poolAt, priceOf, quoteBuy, sharesFor, type Side } from "@/lib/math";

export default function Canaries() {
  const m = useMarket("SOL-PERP");
  const { connected } = useWallet();
  const [pick, setPick] = useState(4);
  const [side, setSide] = useState<Side>("yes");
  const [amount, setAmount] = useState("250");
  const th = THRESHOLDS[Math.floor(pick / 3)], h = HORIZONS[pick % 3];

  const series = useMemo(() => {
    if (!m) return [];
    const hist = m.history.slice(-240);
    return [{ id: `c${pick}`, points: hist.map((s) => ({ t: s.t, v: s.surface[pick] })), color: "#f5b82e", kind: "area" as const }];
  }, [m, pick]);

  if (!m) return null;
  const p = m.now.surface[pick];
  // Effective liquidity implied by the cell's depth (cost to move 5 points),
  // which is what the pm-AMM preview needs.
  const depth = m.now.depth[pick] || 1;
  const pool = poolAt(p, depthToL(p, depth));
  const coll = Number(amount) || 0;
  const shares = coll > 0 ? sharesFor(pool, side, coll) : 0;
  const after = afterBuy(pool, side, shares);
  const avg = shares > 0 ? coll / shares : 0;

  return (
    <>
      <PageHead tag="Canaries · SOL-PERP" title="The feed risk surface.">
        Each cell is a fully collateralized YES/NO market on whether the SOL-PERP trading feed drifts more than a threshold from the independent reference within a window. Prices are probabilities.
      </PageHead>
      <div className="grid gap-4 xl:grid-cols-[1.4fr_1fr]">
        <div className="space-y-4">
          <Card title="Term structure" right={<span className="tag-plain">pm-AMM · tap a cell</span>}>
            <Heatmap surface={m.now.surface} depth={m.now.depth} onPick={setPick} picked={pick} />
            <p className="mt-4 text-xs leading-relaxed text-ink-3">
              Arbitrage rule: a bigger drift can never be more likely than a smaller one, and a longer window never less likely than a shorter one. Violations are flagged in the risk surface, and anyone can call <code className="font-mono text-ink-2">arb_rebalance</code> to trade them back into line.
            </p>
          </Card>
          <Card title={`YES odds · ${thresholdLabel(th)} within ${horizonLabel(h)}`} right={<span className="font-mono text-sm">{pct(p)}</span>}>
            <TimeChart series={series} height={220} percent />
          </Card>
        </div>
        <div className="space-y-4">
          <Card title="Trade canary" right={<Chip tone={side === "yes" ? "warn" : "info"}>{side}</Chip>}>
            <div className="text-sm text-ink-2">Will the SOL-PERP feed drift more than <b className="text-ink">{thresholdLabel(th)}</b> from the reference within <b className="text-ink">{horizonLabel(h)}</b>?</div>
            <div className="mt-4 grid grid-cols-2 gap-2">
              {(["yes", "no"] as const).map((s) => (
                <button key={s} onClick={() => setSide(s)} aria-pressed={side === s} className={`h-12 rounded-xl text-left px-4 transition-colors ${side === s ? "bg-surface-3 ring-1 ring-ink" : "bg-surface-2 hover:bg-surface-3"}`}>
                  <div className="tag-plain">{s}</div>
                  <div className="font-mono text-sm">{(priceOf(pool, s) * 100).toFixed(1)}¢</div>
                </button>
              ))}
            </div>
            <label className="mt-4 block">
              <span className="tag-plain">Spend (USDC)</span>
              <input className="field mt-1.5" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
            </label>
            <dl className="mt-4 space-y-1.5 border-t border-line pt-4 font-mono text-xs">
              <div className="flex justify-between"><dt className="text-ink-3">Shares</dt><dd>{shares.toFixed(2)}</dd></div>
              <div className="flex justify-between"><dt className="text-ink-3">Avg price</dt><dd>{(avg * 100).toFixed(2)}¢</dd></div>
              <div className="flex justify-between"><dt className="text-ink-3">Price after</dt><dd>{(priceOf(after, side) * 100).toFixed(2)}¢</dd></div>
              <div className="flex justify-between"><dt className="text-ink-3">Pays if right</dt><dd className="text-ok">{money(shares)}</dd></div>
            </dl>
            <button className="pill-ink mt-5 w-full" disabled={!connected || coll <= 0}>{connected ? `Buy ${side.toUpperCase()}` : "Connect a wallet to trade"}</button>
          </Card>
          <Card title="Settlement, in plain English">
            <ol className="space-y-3 text-sm leading-relaxed text-ink-2">
              <li><b className="text-ink">Independent price.</b> Canaries settle against a reference built from a median of major exchange prices (Switchboard On-Demand), never against the Pyth feed they protect.</li>
              <li><b className="text-ink">Deterministic.</b> The oracle aggregator records every update's deviation in an on-chain ring buffer and keeps the running max per window. YES wins if that max crossed the threshold at any point.</li>
              <li><b className="text-ink">Permissionless.</b> Anyone can settle an expired window and is paid a keeper reward. One YES + one NO always redeems for 1 USDC.</li>
              <li><b className="text-ink">Integrity.</b> Position caps tighten near expiry and trading freezes in the final slots of each window.</li>
            </ol>
          </Card>
          <div className="grid grid-cols-2 gap-4">
            <Card><Stat label="Cell depth" value={money(depth)} sub="cost to move 5 pts" /></Card>
            <Card><Stat label="Score weight" value={depth < 2000 ? "Low" : "Full"} sub={depth < 2000 ? "thin canaries count less" : "deep enough to count"} tone={depth < 2000 ? "warn" : "ok"} /></Card>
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
