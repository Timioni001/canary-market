"use client";

import Link from "next/link";
import { useMemo } from "react";
import { toast } from "sonner";
import { sampleAt, useLive } from "@/lib/live";
import { priceDecimals } from "@/lib/format";
import { PageHead } from "@/components/shell";
import { Card, Empty, Stat } from "@/components/ui";
import { FirstTradeGuide, GetFundsButton } from "@/components/onboarding";
import { useAccount, usd } from "@/lib/account";
import { money, pct } from "@/lib/math";
import { MyReceipts } from "@/components/receipts";
import { VerifyBalance } from "@/components/solvency";
import { DevnetAccount } from "@/components/devnet-account";

const when = (t: number) => new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(t);

export default function Portfolio() {
  const { account, ready, close, reset } = useAccount();
  const { loaded, catalog, idx, scaleOf } = useLive();

  // Live marks for every market the account holds.
  const marks = useMemo(() => {
    const out: Record<string, number> = {};
    for (const f of catalog.length ? catalog : loaded) out[f.symbol] = sampleAt(f, idx).trading * scaleOf(f);
    return out;
  }, [catalog, loaded, idx, scaleOf]);

  const rows = account.positions.map((p) => {
    const mark = marks[p.market] ?? p.entry;
    const pnl = (p.side === "long" ? 1 : -1) * p.size * (mark / p.entry - 1);
    return { ...p, mark, pnl };
  });
  const upnl = rows.reduce((a, r) => a + r.pnl, 0);
  const margin = rows.reduce((a, r) => a + r.margin, 0);
  const canaryCost = account.canaries.reduce((a, c) => a + c.cost, 0);
  const protectedNotional = account.protections.reduce((a, p) => a + p.maxPayout, 0);
  const exposure = rows.reduce((a, r) => a + r.size, 0);
  const equity = account.usdc + margin + upnl;

  return (
    <>
      <PageHead tag="Portfolio" title="Your positions, in one place." right={account.funded ? <GetFundsButton variant="line" /> : undefined}>
        Positions, profit and loss, funding and protection coverage. In simulation mode this is a paper account kept in your browser with test USDC.
      </PageHead>
      {/* The paper account loads from this browser right after the first paint.
          Until then a skeleton holds the space, so the guide never pushes content down. */}
      {!ready && (
        <div className="space-y-4" role="status" aria-busy="true" aria-label="Loading your account">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            {[0, 1, 2, 3, 4].map((k) => <div key={k} className={`h-24 animate-pulse rounded-[var(--radius-card)] bg-surface-2 motion-reduce:animate-none ${k === 4 ? "col-span-2 lg:col-span-1" : ""}`} />)}
          </div>
          <div className="h-64 animate-pulse rounded-[var(--radius-card)] bg-surface-2 motion-reduce:animate-none" />
        </div>
      )}

      {ready && (
        <>
          <FirstTradeGuide />

        <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
          <Card><Stat label="Equity" value={ready ? usd(equity) : "…"} sub="cash + margin + uPnL" /></Card>
          <Card><Stat label="Available" value={ready ? usd(account.usdc) : "…"} sub="test USDC" /></Card>
          <Card><Stat label="Unrealized PnL" value={<span className={upnl > 0 ? "text-ok" : upnl < 0 ? "text-err" : ""}>{upnl > 0 ? "+" : ""}{money(upnl)}</span>} sub={`realized ${account.realized > 0 ? "+" : ""}${money(account.realized)}`} /></Card>
          <Card><Stat label="Funding paid" value="$0.00" sub="settles hourly on devnet" /></Card>
          <Card className="col-span-2 lg:col-span-1"><Stat label="Protection" value={exposure > 0 ? pct(Math.min(1, protectedNotional / Math.max(1, margin)), 0) : "None"} sub={exposure > 0 ? `of margin covered, up to ${money(protectedNotional, 0)}` : "no open exposure"} /></Card>
        </div>

        <Card className="mt-4" title="Open positions" right={<span className="tag-plain">marked live</span>}>
          {rows.length === 0 ? (
            <Empty>
              <div className="text-center">
                <p>No open positions.</p>
                <Link href="/app/trade" className="pill-line mt-4">Open a trade</Link>
              </div>
            </Empty>
          ) : (
            <div className="-mx-5 overflow-x-auto px-5">
              <table className="w-full min-w-[640px] text-left text-sm">
                <caption className="sr-only">Open paper positions</caption>
                <thead className="tag-plain"><tr className="[&>th]:pb-3 [&>th]:font-normal"><th scope="col">Market</th><th scope="col">Side</th><th scope="col" className="text-right">Size</th><th scope="col" className="text-right">Entry</th><th scope="col" className="text-right">Mark</th><th scope="col" className="text-right">Margin</th><th scope="col" className="text-right">uPnL</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
                <tbody className="font-mono">
                  {rows.map((r) => (
                    <tr key={r.id} className="border-t border-line [&>td]:py-3">
                      <td className="font-sans font-medium"><Link href={`/app/trade?m=${r.market}`} className="hover:underline">{r.market}</Link></td>
                      <td className={`capitalize ${r.side === "long" ? "text-ok" : "text-err"}`}>{r.side} {r.lev.toFixed(1)}x</td>
                      <td className="text-right">{money(r.size)}</td>
                      <td className="text-right">{r.entry.toFixed(priceDecimals(r.entry))}</td>
                      <td className="text-right">{r.mark.toFixed(priceDecimals(r.mark))}</td>
                      <td className="text-right">{money(r.margin)}</td>
                      <td className={`text-right ${r.pnl > 0 ? "text-ok" : r.pnl < 0 ? "text-err" : ""}`}>{r.pnl >= 0 ? "+" : ""}{money(r.pnl)}</td>
                      <td className="text-right font-sans">
                        <div className="flex justify-end gap-2">
                          <Link href={`/app/protect?m=${r.market}`} className="rounded-full border border-line px-3 py-1 text-xs text-ink-2 hover:border-ink hover:text-ink">Protect</Link>
                          <button type="button" onClick={() => { const v = close(r.id, r.mark); toast.success("Position closed", { description: `Realized ${v >= 0 ? "+" : ""}${money(v)}.` }); }} className="rounded-full border border-line px-3 py-1 text-xs text-ink-2 hover:border-ink hover:text-ink">Close</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <Card title="Protection and canaries" right={<span className="tag-plain">{money(canaryCost + account.protections.reduce((a, p) => a + p.cost, 0))} spent</span>}>
            {account.protections.length + account.canaries.length === 0 ? (
              <Empty>
                <div className="text-center">
                  <p>Nothing covered yet.</p>
                  <Link href="/app/protect" className="pill-line mt-4">Protect a position</Link>
                </div>
              </Empty>
            ) : (
              <ul className="divide-y divide-line">
                {account.protections.map((p) => (
                  <li key={p.id} className="flex items-start justify-between gap-4 py-3 text-sm">
                    <div className="min-w-0">
                      <div className="font-medium">{p.market} protection</div>
                      <div className="text-ink-2">Pays up to {money(p.maxPayout, 0)} if the feed breaks within {p.window}. Covers {Math.round(p.cover * 100)}% of the loss.</div>
                    </div>
                    <div className="shrink-0 text-right font-mono text-xs text-ink-3">{money(p.cost)}<br />{when(p.boughtAt)}</div>
                  </li>
                ))}
                {account.canaries.map((c) => (
                  <li key={c.id} className="flex items-start justify-between gap-4 py-3 text-sm">
                    <div className="min-w-0">
                      <div className="font-medium">{c.shares.toFixed(0)} {c.side.toUpperCase()}</div>
                      <div className="text-ink-2">{c.question}. Pays {money(c.shares)} if it resolves {c.side.toUpperCase()}.</div>
                    </div>
                    <div className="shrink-0 text-right font-mono text-xs text-ink-3">{money(c.cost)}<br />{when(c.boughtAt)}</div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="History" right={account.history.length > 0 ? <button type="button" onClick={() => { if (confirm("Reset the paper account? This clears positions, protection and history.")) reset(); }} className="text-xs text-ink-3 underline-offset-4 hover:text-ink hover:underline">Reset account</button> : undefined}>
            {account.history.length === 0 ? (
              <Empty>Your activity shows up here.</Empty>
            ) : (
              <ol className="max-h-[420px] divide-y divide-line overflow-y-auto overscroll-contain">
                {account.history.map((h) => (
                  <li key={h.id} className="flex items-start justify-between gap-4 py-3 text-sm">
                    <span className="min-w-0 text-ink-2">{h.text}</span>
                    <span className="shrink-0 text-right font-mono text-xs">
                      <span className={h.amount > 0 ? "text-ok" : "text-ink-2"}>{h.amount > 0 ? "+" : h.amount < 0 ? "-" : ""}{usd(Math.abs(h.amount))}</span>
                      <br /><span className="text-ink-3">{when(h.t)}</span>
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <DevnetAccount />
          <MyReceipts />
          <VerifyBalance />
        </div>
        </>
      )}
    </>
  );
}
