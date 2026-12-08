"use client";

import { voice } from "@/lib/reflexes";
import { useMemo, useState } from "react";
import { useWallet } from "@/components/wallet";
import { useLive, useMarket } from "@/lib/live";
import { PageHead } from "@/components/shell";
import { Card, Chip, Stat, PageSkeleton } from "@/components/ui";
import { TimeChart } from "@/components/lazy-chart";
import { clock, money } from "@/lib/math";

const TRANCHES = [
  { id: "senior", name: "Senior", share: 0.7, apy: 0.072, tone: "info" as const, note: "Paid first, absorbs losses last. Lower, steadier yield." },
  { id: "junior", name: "Junior", share: 0.3, apy: 0.246, tone: "muted" as const, note: "Absorbs first loss in exchange for a larger share of fees." },
];

export default function Vault() {
  const m = useMarket("SOL-PERP");
  const { markets, idx } = useLive();
  const { connected } = useWallet();
  const [tranche, setTranche] = useState("senior");
  const [amount, setAmount] = useState("5000");

  const series = useMemo(() => {
    if (!m) return [];
    const h = m.history;
    return [
      { id: "ins", points: h.map((s) => ({ t: s.t, v: s.insurance })), color: "--ink", kind: "area" as const },
    ];
  }, [m]);

  const history = useMemo(() => {
    return markets.flatMap((x) => {
      const now = x.replay.on.samples[Math.min(idx, x.replay.on.samples.length - 1)];
      return x.replay.on.events.filter((e) => e.t <= now.t && (e.kind === "protection" || (e.kind === "settlement" && e.text.includes("paid")))).map((e) => ({ ...e, symbol: x.symbol }));
    }).sort((a, b) => b.t - a.t).slice(0, 12);
  }, [markets, idx]);

  if (!m) return <PageSkeleton />;
  const tvl = m.now.vault_equity;
  return (
    <>
      <PageHead tag="Vault" title="Provide liquidity, choose your risk." art="dawn">
        The LP vault is the counterparty to trader flow. It is split into a senior and a junior tranche, and it buys Canary Shield by reflex when the Canary Score rises, paid for from a share of trading fees.
      </PageHead>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card><Stat label="Vault TVL" value={money(tvl)} sub="marked at the reference price" /></Card>
        <Card><Stat label="Insurance fund" value={money(m.now.insurance)} sub="liquidation fees + 30% of trading fees" /></Card>
        <Card><Stat label="Bad debt absorbed" value={money(m.now.bad_debt)} sub="insurance first, then ADL" /></Card>
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_1fr_1.1fr]">
        {TRANCHES.map((t) => (
          <Card key={t.id} title={`${t.name} tranche`} right={<Chip tone={t.tone}>{(t.apy * 100).toFixed(1)}% APY</Chip>}>
            <div className="font-display text-3xl font-semibold num">{money(tvl * t.share)}</div>
            <p className="mt-2 text-sm leading-relaxed text-ink-2">{t.note}</p>
            <div className="mt-4 h-1.5 rounded-full bg-surface-3">
              <div className={`h-full rounded-full ${t.id === "senior" ? "bg-ink" : "bg-ink-3"}`} style={{ width: `${t.share * 100}%` }} />
            </div>
            <div className="mt-1.5 font-mono text-[11px] text-ink-3">{Math.round(t.share * 100)}% of vault</div>
          </Card>
        ))}
        <Card title="Deposit">
          <div className="seg w-full" role="group" aria-label="Tranche">
            {TRANCHES.map((t) => <button key={t.id} className="flex-1" aria-pressed={tranche === t.id} onClick={() => setTranche(t.id)}>{t.name}</button>)}
          </div>
          <label className="mt-4 block">
            <span className="tag-plain">Amount (USDC)</span>
            <input className="field mt-1.5" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} />
          </label>
          <p className="mt-3 text-xs text-ink-3">Loss waterfall: insurance fund → junior → senior. Withdrawals are capped so the solvency invariant always holds.</p>
          <button className="pill-ink mt-4 w-full" disabled={!connected}>{connected ? `Deposit to ${tranche}` : "Connect a wallet to deposit"}</button>
        </Card>
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-[1.3fr_1fr]">
        <Card title="Insurance fund"><TimeChart series={series} height={240} /></Card>
        <Card title="Auto-protection history">
          <ul className="space-y-3">
            {history.length === 0 && <li className="text-sm text-ink-3">No protection bought yet. It triggers when a market leaves Normal.</li>}
            {history.map((e, k) => (
              <li key={k} className="flex gap-3 text-sm">
                <span className="w-12 shrink-0 font-mono text-xs text-ink-3">{clock(e.t)}</span>
                <span className="w-20 shrink-0 font-mono text-xs text-ink-2">{e.symbol}</span>
                <span className={e.kind === "settlement" ? "text-ok" : "text-ink-2"}>{voice(e)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
