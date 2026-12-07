"use client";

// Public metrics. Until the programs are live, the headline numbers come from
// the four incident replays (the same canary-math code the programs run), and
// the page says so. Once the indexer is connected, the live tiles read chain
// state instead.

import Link from "next/link";
import { useMemo } from "react";
import { useLive } from "@/lib/live";
import { useChainLive, fp } from "@/lib/indexer";
import { PageHead } from "@/components/shell";
import { Card, Chip, Stat } from "@/components/ui";
import { money } from "@/lib/math";
import type { Replay } from "@/lib/replay";
import { SolvencyCard } from "@/components/solvency";

/** Seconds from the first Elevated state to the first 5% drift; null if no warning came first. */
function leadTime(r: Replay): number | null {
  const s = r.on.samples;
  const warn = s.find((x) => x.state >= 1)?.t;
  const drift = s.find((x) => Math.abs(x.deviation_bps) >= 500)?.t;
  if (warn == null || drift == null || warn > drift) return null;
  return drift - warn;
}

const mins = (s: number) => `${(s / 60).toFixed(s < 600 ? 1 : 0)} min`;

export default function Metrics() {
  const { markets, ready, idx } = useLive();
  const { doc, source } = useChainLive();

  const sim = useMemo(() => {
    const rows = markets.map((m) => {
      const r = m.replay;
      return {
        id: r.id,
        title: r.title,
        market: m.symbol,
        falseOff: r.off.summary.false_liquidations,
        falseOn: r.on.summary.false_liquidations,
        debtOff: r.off.summary.bad_debt,
        debtOn: r.on.summary.bad_debt,
        drawOff: r.off.summary.vault_drawdown,
        drawOn: r.on.summary.vault_drawdown,
        protection: r.on.summary.protection_spent,
        payouts: r.on.summary.canary_payout_vault + r.on.summary.canary_payout_insurance + r.on.summary.canary_payout_trader_a,
        lead: leadTime(r),
      };
    });
    const sum = (f: (x: (typeof rows)[number]) => number) => rows.reduce((a, x) => a + f(x), 0);
    const leads = rows.map((r) => r.lead).filter((x): x is number => x != null).sort((a, b) => a - b);
    return {
      rows,
      falsePrevented: sum((r) => r.falseOff - r.falseOn),
      debtPrevented: sum((r) => r.debtOff - r.debtOn),
      drawAvoided: sum((r) => r.drawOff - r.drawOn),
      protection: sum((r) => r.protection),
      payouts: sum((r) => r.payouts),
      warned: leads.length,
      medianLead: leads.length ? leads[Math.floor((leads.length - 1) / 2)] : null,
    };
  }, [markets]);

  // Live tiles: chain state when the indexer is connected, otherwise the simulator stream.
  const live = useMemo(() => {
    if (doc) {
      const oi = doc.markets.reduce((a, m) => a + fp(m.oiLong) + fp(m.oiShort), 0);
      const vol = doc.markets.reduce((a, m) => a + fp(m.volume), 0);
      return { oi, vol: money(vol), wallets: doc.accounts.length.toLocaleString("en-US") };
    }
    const oi = markets.reduce((a, m) => a + m.replay.on.samples[Math.min(idx, m.replay.on.samples.length - 1)].open_interest, 0);
    return { oi, vol: "On deploy", wallets: "On deploy" };
  }, [doc, markets, idx]);

  return (
    <>
      <PageHead tag="Metrics" title="The numbers, in public." right={source === "chain" ? <Chip tone="info" live>Devnet · live</Chip> : <Chip tone="test">Replays · simulation</Chip>}>
        What Canary Markets prevents and how the protocol is used. Replay figures come from the same risk code the programs run, replayed on four real incident patterns with Canary off and on.
      </PageHead>

      <h2 className="sr-only">What Canary prevented in replays</h2>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card><Stat label="False liquidations prevented" value={ready ? sim.falsePrevented.toLocaleString("en-US") : "…"} sub="healthy at the reference, liquidated anyway (off) vs none (on)" /></Card>
        <Card><Stat label="Bad debt prevented" value={ready ? money(sim.debtPrevented) : "…"} sub="left with the vault after liquidations" /></Card>
        <Card><Stat label="Vault drawdown avoided" value={ready ? money(sim.drawAvoided) : "…"} sub="summed over the four replays" /></Card>
        <Card><Stat label="Early warning" value={ready ? `${sim.warned} of ${sim.rows.length}` : "…"} sub={sim.medianLead != null ? `incidents, median ${mins(sim.medianLead)} before a 5% drift` : "incidents"} /></Card>
      </div>

      <h2 className="mb-3 mt-10 font-display text-xl font-semibold tracking-tight">Usage</h2>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card><Stat label="Open interest" value={ready || doc ? money(live.oi) : "…"} sub={source === "chain" ? "devnet, all markets" : "simulated, all markets"} /></Card>
        <Card><Stat label="Volume" value={live.vol} sub={source === "chain" ? "devnet, all time" : "read from the indexer"} /></Card>
        <Card><Stat label="Unique wallets" value={live.wallets} sub={source === "chain" ? "margin accounts" : "read from the indexer"} /></Card>
        <Card><Stat label="Protection bought" value={ready ? money(sim.protection) : "…"} sub={`canaries paid ${money(sim.payouts)} back in replays`} /></Card>
      </div>

      <h2 className="mb-3 mt-10 font-display text-xl font-semibold tracking-tight">Solvency</h2>
      <SolvencyCard />

      <Card className="mt-10" title="By incident" right={<Link href="/app/replay" className="text-sm text-ink-2 underline-offset-4 hover:text-ink hover:underline">Open the Replay Lab</Link>}>
        <div className="-mx-5 overflow-x-auto px-5">
          <table className="w-full min-w-[720px] text-left text-sm">
            <caption className="sr-only">Canary off versus on, per replayed incident</caption>
            <thead className="tag-plain">
              <tr className="[&>th]:pb-3 [&>th]:font-normal">
                <th scope="col">Incident</th>
                <th scope="col" className="text-right">False liquidations<br />off → on</th>
                <th scope="col" className="text-right">Bad debt<br />off → on</th>
                <th scope="col" className="text-right">Vault drawdown<br />off → on</th>
                <th scope="col" className="text-right">Warning before 5% drift</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {sim.rows.map((r) => (
                <tr key={r.id} className="border-t border-line [&>td]:py-3">
                  <td className="font-sans"><div className="font-medium">{r.title}</div><div className="text-xs text-ink-3">shown as {r.market}</div></td>
                  <td className="text-right">{r.falseOff} → <b>{r.falseOn}</b></td>
                  <td className="text-right">{money(r.debtOff)} → <b>{money(r.debtOn)}</b></td>
                  <td className="text-right">{money(r.drawOff)} → <b>{money(r.drawOn)}</b></td>
                  <td className="text-right">{r.lead != null ? mins(r.lead) : <span className="font-sans text-ink-3">none: a single print gives no warning; the dual-feed rule stops the liquidations</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-4 text-xs leading-relaxed text-ink-3">Replays are simulations of the protocol logic, not on-chain results. A false liquidation is one where the account was healthy at the independent reference price. Early warning counts the time from the first Elevated state to the first 5% drift.</p>
      </Card>
    </>
  );
}
