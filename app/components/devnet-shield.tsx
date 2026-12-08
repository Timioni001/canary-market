"use client";

// Canary Shield for a real devnet position: shown on Protect when the
// connected wallet holds a position in this market and the 1 hour canary
// pools are open. The protection program re-checks the basket on chain.

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { ShieldCheck } from "lucide-react";
import { useSend, useWallet } from "./wallet";
import { Card } from "./ui";
import { INDEXER_URL, type LiveCell, type LiveDoc } from "@/lib/indexer";
import { explorerTx } from "@/lib/chain";
import { money } from "@/lib/math";

const HOUR = 3_600;

export function DevnetShield({ symbol }: { symbol: string }) {
  const { address } = useWallet();
  const send = useSend();
  const [busy, setBusy] = useState(false);
  const live = useQuery({ queryKey: ["live"], enabled: !!INDEXER_URL && !!address, queryFn: async () => (await fetch(`${INDEXER_URL}/live`)).json() as Promise<LiveDoc> });
  const market = live.data?.markets?.find((x) => x.symbol === symbol);
  const legs = (market?.risk?.cells ?? []).flat().filter((c): c is LiveCell => !!c && c.horizonSecs === HOUR && c.status === 0 && c.secsLeft > 120);
  const q = useQuery({
    queryKey: ["devnet-shield", address, market?.key, legs.map((l) => l.pool).join(",")],
    enabled: !!address && !!market && legs.length > 0,
    refetchInterval: 20_000,
    retry: false,
    queryFn: async () => {
      const { PublicKey } = await import("@solana/web3.js");
      const { planShield } = await import("@/lib/onchain");
      try {
        return await planShield({ owner: new PublicKey(address!), market: new PublicKey(market!.key), legs: legs.map((l) => ({ pool: new PublicKey(l.pool), priceYes: l.priceYes })) });
      } catch {
        return null; // no devnet position in this market
      }
    },
  });
  const plan = q.data;
  if (!plan || !send) return null;

  const buy = async () => {
    setBusy(true);
    try {
      // Plan again from fresh prices and the position as it stands now: a fill
      // that lands after the last plan changes the loss the program re-checks.
      const doc = await live.refetch();
      const fresh = await q.refetch();
      const now = fresh.data ?? plan;
      if (!doc.data) throw new Error("Could not read the latest prices.");
      const sig = await send(now.ixs);
      toast.success("Canary Shield bought on devnet", {
        description: `Pays up to ${money(now.maxPayout, 2)} if the ${symbol} feed drifts past the 1 hour thresholds.`,
        action: { label: "View", onClick: () => window.open(explorerTx(sig), "_blank", "noopener") },
      });
      void q.refetch();
    } catch (e) {
      toast.error("Shield not sent", { description: String((e as Error).message ?? e).slice(0, 200) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Your devnet position" right={<ShieldCheck className="size-4 text-ink-3" aria-hidden />} className="mb-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="text-sm text-ink-2">
          {money(plan.size, 2)} {symbol} {plan.side}. Cover 80% of the loss if the feed breaks within the hour: up to <span className="text-ink num">{money(plan.maxPayout, 2)}</span> for <span className="text-ink num">{money(plan.cost, 2)}</span>.
        </p>
        <button type="button" onClick={buy} disabled={busy} className="pill-ink h-11 px-5">
          {busy ? "Sending…" : `Shield on devnet for ${money(plan.cost, 2)}`}
        </button>
      </div>
    </Card>
  );
}
