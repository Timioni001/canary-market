"use client";

// The connected wallet's real margin account on devnet: collateral and open
// positions, read straight from the chain. Hidden until the wallet has one.

import { useQuery } from "@tanstack/react-query";
import { useWallet } from "./wallet";
import { Card } from "./ui";
import { explorerAccount } from "@/lib/chain";
import { INDEXER_URL, type LiveDoc } from "@/lib/indexer";

export function DevnetAccount() {
  const { address } = useWallet();
  const q = useQuery({
    queryKey: ["margin", address],
    enabled: !!address,
    refetchInterval: 15_000,
    queryFn: async () => {
      const { PublicKey } = await import("@solana/web3.js");
      const { readMargin } = await import("@/lib/onchain");
      const { marginAddress, exchangeAddress } = await import("@/lib/desert");
      const owner = new PublicKey(address!);
      return { m: await readMargin(owner), key: marginAddress(exchangeAddress(), owner).toBase58() };
    },
  });
  const live = useQuery({ queryKey: ["live"], enabled: !!INDEXER_URL && !!q.data?.m, queryFn: async () => (await fetch(`${INDEXER_URL}/live`)).json() as Promise<LiveDoc> });
  const m = q.data?.m;
  if (!m) return null;
  const name = (i: number) => live.data?.markets?.find((x) => x.index === i)?.symbol ?? `Market ${i}`;
  return (
    <Card title="Devnet account" right={<a href={explorerAccount(q.data!.key)} target="_blank" rel="noopener noreferrer" className="text-xs text-ink-3 underline-offset-4 hover:text-ink hover:underline">Explorer</a>}>
      <p className="font-mono text-sm">Collateral <span className="text-ink num">${m.collateral.toLocaleString("en-US", { maximumFractionDigits: 2 })}</span></p>
      {m.slots.length === 0 ? <p className="mt-2 text-sm text-ink-2">No open positions.</p> : (
        <ul className="mt-2 space-y-1 font-mono text-xs text-ink-2">
          {m.slots.map((s) => (
            <li key={s.market}>{name(s.market)} · {s.base > 0 ? "long" : s.base < 0 ? "short" : "orders"} {Math.abs(s.base).toLocaleString("en-US", { maximumFractionDigits: 4 })} · entry ${s.base ? Math.abs(s.quote / s.base).toLocaleString("en-US", { maximumFractionDigits: 4 }) : "-"}</li>
          ))}
        </ul>
      )}
    </Card>
  );
}
