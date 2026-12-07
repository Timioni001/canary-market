"use client";

// Desert Mode (U1): a banner on every app page once keepers have gone
// silent long enough, and the Exit flow. The Exit flow builds every
// transaction in this browser from raw instruction bytes (lib/desert.ts) and
// sends it with the user's wallet: no keeper, indexer or server involved.

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { CloudOff, ArrowUpRight } from "lucide-react";
import { readExchange, explorerTx, type ExchangeState } from "@/lib/chain";
import { useSend, useWallet } from "./wallet";
import { Card } from "./ui";

/** Exchange state, polled. null before the exchange exists on chain. */
export function useExchangeState() {
  return useQuery({ queryKey: ["exchange-state"], queryFn: readExchange, refetchInterval: 30_000, staleTime: 15_000, retry: 1 });
}

/** Slots left before anyone may trigger Desert Mode; 0 when due, null when off or already on. */
export function slotsLeft(e: ExchangeState, slot: bigint): bigint | null {
  if (e.desert || e.desertAfterSlots === 0n) return null;
  const due = e.lastCrankSlot + e.desertAfterSlots + 1n;
  return slot >= due ? 0n : due - slot;
}

export function DesertBanner() {
  const { data } = useExchangeState();
  if (!data) return null;
  const left = slotsLeft(data.e, data.slot);
  if (!data.e.desert && left !== 0n) return null;
  return (
    <div role="alert" className="border-b border-sev-3/40 bg-sev-3/10">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 text-sm md:px-6">
        <CloudOff className="size-4 shrink-0 text-sev-3" aria-hidden />
        <p className="min-w-0 flex-1 text-ink">
          <span className="font-semibold">Desert Mode.</span>{" "}
          {data.e.desert
            ? "Keepers stopped, so the exchange is withdraw-only. Positions settle at the reference price and you can take your money out yourself."
            : "Keepers have been silent past the limit. Anyone can now switch the exchange to withdraw-only."}
        </p>
        <Link href="/app/exit" className="pill-ink h-8 px-4">Exit</Link>
      </div>
    </div>
  );
}

type Step = "trigger" | "settle" | "exit";

export function ExitFlow() {
  const { data, isLoading, refetch } = useExchangeState();
  const { connected, address } = useWallet();
  const send = useSend();
  const [busy, setBusy] = useState<Step | null>(null);
  const [done, setDone] = useState<{ step: Step; sig: string }[]>([]);

  async function run(step: Step) {
    if (!send || !address || !data) return;
    setBusy(step);
    try {
      // web3.js loads only here, when someone actually exits.
      const d = await import("@/lib/desert");
      const { getAccounts } = await import("@/lib/rpc");
      const { PublicKey } = await import("@solana/web3.js");
      const owner = new PublicKey(address);
      const markets = Array.from({ length: data.e.nMarkets }, (_, i) => d.marketAddress(i));
      const infos = await getAccounts(markets.map((m) => m.toBase58()));
      const views = infos.map((a, i) => ({ market: markets[i], ...d.decodeMarket(a!.data) }));
      let ixs: unknown[];
      if (step === "trigger") ixs = [d.triggerDesertIx()];
      else if (step === "settle") ixs = views.filter((v) => v.settlePrice === 0n).map((v) => d.settleMarketDesertIx(v.market, v.feed));
      else {
        const info = await getAccounts([d.exchangeAddress().toBase58()]);
        const ex = d.decodeExchange(info[0]!.data);
        ixs = [d.createAtaIdempotentIx(owner, owner, ex.collateralMint), d.desertExitIx({ owner, exchange: ex, markets: views })];
      }
      if (ixs.length === 0) { toast.message("Nothing to do: every market is already settled."); return; }
      const sig = await send(ixs);
      setDone((x) => [...x, { step, sig }]);
      toast.success(step === "exit" ? "Withdrawn to your wallet" : "Done", { description: `Transaction ${sig.slice(0, 8)}…` });
      refetch();
    } catch (e) {
      toast.error("The transaction did not go through", { description: e instanceof Error ? e.message.slice(0, 180) : String(e) });
    } finally {
      setBusy(null);
    }
  }

  if (isLoading) return <div className="h-64 animate-pulse rounded-[var(--radius-card)] bg-surface-2 motion-reduce:animate-none" />;
  if (!data) {
    return (
      <Card>
        <p className="text-sm text-ink-2">The exchange is not live on devnet yet, so there is nothing to exit. Once it is, this page works with only your wallet and a Solana RPC.</p>
      </Card>
    );
  }
  const left = slotsLeft(data.e, data.slot);
  const steps: { id: Step; title: string; body: string; ready: boolean }[] = [
    { id: "trigger", title: "Switch on Desert Mode", body: "Anyone can do this once no keeper has cranked for the set number of slots. It cannot be undone.", ready: !data.e.desert && left === 0n },
    { id: "settle", title: "Settle the markets", body: "Fixes each market's settlement price at the 30-minute reference TWAP from the oracle ring.", ready: data.e.desert },
    { id: "exit", title: "Close and withdraw", body: "Closes every position at its settlement price and sends your whole balance to your wallet. Only you sign.", ready: data.e.desert },
  ];
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <Card title="Exit without anyone's help">
        <ol className="space-y-4">
          {steps.map((s, i) => {
            const sig = done.find((x) => x.step === s.id)?.sig;
            return (
              <li key={s.id} className="flex gap-4">
                <span className={`mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border font-mono text-xs ${sig ? "border-ink bg-ink text-bg" : "border-line-2 text-ink-2"}`}>{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{s.title}</p>
                  <p className="mt-1 text-sm text-ink-2">{s.body}</p>
                  {sig ? (
                    <a href={explorerTx(sig)} target="_blank" rel="noreferrer" className="mt-2 inline-flex min-h-8 items-center gap-1 font-mono text-xs text-ink-3 hover:text-ink">View transaction <ArrowUpRight className="size-3" aria-hidden /></a>
                  ) : (
                    <button type="button" disabled={!connected || !s.ready || busy !== null} onClick={() => run(s.id)} className="pill-line mt-3 h-9 disabled:cursor-not-allowed disabled:opacity-40">
                      {busy === s.id ? "Waiting for your wallet…" : !connected ? "Connect a wallet" : s.title}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </Card>
      <Card title="Status">
        <dl className="space-y-3 text-sm">
          <div className="flex justify-between gap-4"><dt className="text-ink-2">Desert Mode</dt><dd className="font-mono">{data.e.desert ? "On" : "Off"}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-ink-2">Last keeper crank</dt><dd className="font-mono">slot {data.e.lastCrankSlot.toString()}</dd></div>
          <div className="flex justify-between gap-4"><dt className="text-ink-2">Limit</dt><dd className="font-mono">{data.e.desertAfterSlots.toString()} slots</dd></div>
          {left !== null && <div className="flex justify-between gap-4"><dt className="text-ink-2">Can trigger in</dt><dd className="font-mono">{left === 0n ? "now" : `${left.toString()} slots`}</dd></div>}
        </dl>
        <p className="mt-5 text-xs leading-relaxed text-ink-3">No frontend needed either. From a terminal with your key file:</p>
        <pre className="mt-2 overflow-x-auto rounded-xl bg-surface-2 p-3 font-mono text-[11px] text-ink-2">KEYPAIR=~/.config/solana/id.json npm run desert-exit</pre>
      </Card>
    </div>
  );
}
