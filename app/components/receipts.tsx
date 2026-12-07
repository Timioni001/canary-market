"use client";

// Liquidation receipts (U3). Each liquidation emits a LiquidationReceipt
// event with the account's health at the trading price and at the
// independent reference price. These views read it straight from the
// transaction logs over RPC, so they work without the indexer; when the
// indexer is connected the Risk Feed lists every receipt.

import Link from "next/link";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { fetchReceipts, receiptsForAccount, explorerTx, explorerAccount, verdict, fpNum, type Receipt } from "@/lib/chain";
import { useRows, INDEXER_URL } from "@/lib/indexer";
import { useWallet } from "./wallet";
import { Card, Empty } from "./ui";

const price = (x: bigint) => fpNum(x).toLocaleString("en-US", { maximumFractionDigits: 4 });
const ratio = (bps: bigint) => (bps >= 10n ** 15n ? "no position" : `${(Number(bps) / 100).toFixed(1)}%`);
const shortKey = (k: string) => `${k.slice(0, 4)}…${k.slice(-4)}`;

export function receiptHref(sig: string) {
  return `/app/receipt?sig=${encodeURIComponent(sig)}`;
}

/** The full receipt for one transaction (public page). */
export function ReceiptView({ sig }: { sig: string }) {
  const q = useQuery({ queryKey: ["receipt", sig], queryFn: () => fetchReceipts(sig), enabled: sig.length > 60, retry: 1 });
  if (sig.length < 60) return <Card><p className="text-sm text-ink-2">Add a transaction signature to the link, for example /app/receipt?sig=…</p></Card>;
  if (q.isLoading) return <div className="h-80 animate-pulse rounded-[var(--radius-card)] bg-surface-2 motion-reduce:animate-none" />;
  if (q.error) return <Card><p className="text-sm text-ink-2">Could not load that transaction from devnet. Check the signature and try again.</p></Card>;
  if (!q.data?.length) return <Card><p className="text-sm text-ink-2">That transaction has no liquidation receipt.</p></Card>;
  return <div className="space-y-4">{q.data.map((r, i) => <ReceiptCard key={i} r={r} />)}</div>;
}

function ReceiptCard({ r }: { r: Receipt }) {
  const rows: [string, string, string][] = [
    ["Price", price(r.tradingPrice), price(r.referencePrice)],
    ["Equity", `$${price(r.equityAtTrading)}`, `$${price(r.equityAtReference)}`],
    ["Maintenance margin", `$${price(r.maintenanceAtTrading)}`, `$${price(r.maintenanceAtReference)}`],
    ["Margin ratio", ratio(r.marginRatioTradingBps), ratio(r.marginRatioReferenceBps)],
    ["Unhealthy", r.unhealthyAtTrading ? "Yes" : "No", r.unhealthyAtReference ? "Yes" : "No"],
  ];
  return (
    <Card title="Liquidation receipt" right={<span className="tag-plain">slot {r.slot.toString()}</span>}>
      <p className="font-display text-2xl font-semibold tracking-tight">{verdict(r)}</p>
      <p className="mt-2 text-sm text-ink-2">
        A position is liquidated when equity falls below maintenance margin. Here is that check at the trading price (Pyth) and at the independent reference price, exactly as the program saw them.
      </p>
      <div className="-mx-5 mt-5 overflow-x-auto px-5">
        <table className="w-full min-w-[480px] text-left text-sm">
          <caption className="sr-only">Health at the trading price and at the reference price</caption>
          <thead className="tag-plain"><tr className="[&>th]:pb-3 [&>th]:font-normal"><th scope="col">Check</th><th scope="col" className="text-right">Trading price</th><th scope="col" className="text-right">Reference price</th></tr></thead>
          <tbody className="font-mono">
            {rows.map(([k, a, b]) => <tr key={k} className="border-t border-line [&>td]:py-2.5"><td className="font-sans text-ink-2">{k}</td><td className="text-right">{a}</td><td className="text-right">{b}</td></tr>)}
          </tbody>
        </table>
      </div>
      <dl className="mt-5 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div className="flex justify-between gap-4"><dt className="text-ink-2">Feeds apart</dt><dd className="font-mono">{(r.deviationBps / 100).toFixed(2)}%</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-ink-2">Both feeds required</dt><dd className="font-mono">{r.dualFeedRequired ? `yes, ${r.confirmations} of ${r.required} checks` : "no, feeds agreed"}</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-ink-2">Mark price</dt><dd className="font-mono">{price(r.markPrice)}</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-ink-2">Time</dt><dd className="font-mono">{new Date(r.unixTs * 1000).toLocaleString()}</dd></div>
      </dl>
      <div className="mt-5 flex flex-wrap gap-x-5 gap-y-2 border-t border-line pt-4 font-mono text-xs text-ink-3">
        <a href={explorerTx(r.sig)} target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center gap-1 hover:text-ink">Transaction {shortKey(r.sig)} <ArrowUpRight className="size-3" aria-hidden /></a>
        <a href={explorerAccount(r.account)} target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center gap-1 hover:text-ink">Account {shortKey(r.account)} <ArrowUpRight className="size-3" aria-hidden /></a>
        <a href={explorerAccount(r.owner)} target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center gap-1 hover:text-ink">Owner {shortKey(r.owner)} <ArrowUpRight className="size-3" aria-hidden /></a>
        <a href={explorerAccount(r.market)} target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center gap-1 hover:text-ink">Market {shortKey(r.market)} <ArrowUpRight className="size-3" aria-hidden /></a>
      </div>
    </Card>
  );
}

/** Portfolio: on-chain liquidations of the connected wallet, each with a receipt link. */
export function MyReceipts() {
  const { address } = useWallet();
  const [margin, setMargin] = useState<string | null>(null);
  useEffect(() => {
    if (!address) { setMargin(null); return; }
    let live = true;
    import("@/lib/desert").then(async (d) => {
      const { PublicKey } = await import("@solana/web3.js");
      if (live) setMargin(d.marginAddress(d.exchangeAddress(), new PublicKey(address)).toBase58());
    });
    return () => { live = false; };
  }, [address]);
  const q = useQuery({ queryKey: ["my-receipts", margin], queryFn: () => receiptsForAccount(margin!), enabled: !!margin, staleTime: 60_000, retry: 1 });
  return (
    <Card title="On-chain liquidations" right={<span className="tag-plain">devnet</span>}>
      {!address ? (
        <Empty>Connect a wallet to see liquidation receipts for your on-chain account.</Empty>
      ) : q.isLoading || !margin ? (
        <div className="h-16 animate-pulse rounded-xl bg-surface-2 motion-reduce:animate-none" />
      ) : !q.data?.length ? (
        <Empty>No liquidations. If one ever happens, its receipt shows why, at both prices.</Empty>
      ) : (
        <ul className="divide-y divide-line">
          {q.data.map((r) => (
            <li key={r.sig} className="flex items-center justify-between gap-4 py-3 text-sm">
              <span className="min-w-0 text-ink-2">Liquidated at {price(r.tradingPrice)} (reference {price(r.referencePrice)}), slot {r.slot.toString()}</span>
              <Link href={receiptHref(r.sig)} className="shrink-0 rounded-full border border-line px-3 py-1 text-xs text-ink-2 hover:border-ink hover:text-ink">View receipt</Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

interface ReceiptRow { sig: string; slot: string; ts: string | null; account: string; trading_price: string; reference_price: string; unhealthy_at_trading: boolean; unhealthy_at_reference: boolean }

/** Risk Feed tab: every receipt from the indexer, or a lookup by signature without it. */
export function ReceiptsTab() {
  const rows = useRows<ReceiptRow>("/receipts", { limit: "60" }, "liquidation_receipts");
  const [sig, setSig] = useState("");
  return (
    <div>
      <form className="mb-4 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (sig.trim()) window.location.href = receiptHref(sig.trim()); }}>
        <label htmlFor="receipt-sig" className="sr-only">Transaction signature</label>
        <input id="receipt-sig" value={sig} onChange={(e) => setSig(e.target.value)} placeholder="Look up a liquidation by transaction signature" className="h-10 min-w-0 flex-1 rounded-full border border-line bg-surface-2 px-4 font-mono text-xs outline-none focus:border-ink" />
        <button type="submit" className="pill-line">Open receipt</button>
      </form>
      {!INDEXER_URL ? (
        <p className="text-sm text-ink-3">The full list appears once the indexer is connected. Any receipt opens directly from its signature, read from devnet.</p>
      ) : rows.isLoading ? (
        <div className="h-24 animate-pulse rounded-xl bg-surface-2 motion-reduce:animate-none" />
      ) : !rows.data?.length ? (
        <p className="text-sm text-ink-3">No liquidations yet.</p>
      ) : (
        <ul className="divide-y divide-line">
          {rows.data.map((r) => (
            <li key={r.sig} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <span className="font-mono text-xs text-ink-3">{r.ts ? new Date(r.ts).toLocaleString() : `slot ${r.slot}`}</span>
              <span className="min-w-0 flex-1 text-ink-2">{shortKey(r.account)} · {r.unhealthy_at_trading && r.unhealthy_at_reference ? "unhealthy at both prices" : "unhealthy at the trading price"}</span>
              <Link href={receiptHref(r.sig)} className="rounded-full border border-line px-3 py-1 text-xs text-ink-2 hover:border-ink hover:text-ink">View receipt</Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
