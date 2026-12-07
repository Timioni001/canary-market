"use client";

// Proof of Risk (U12): the latest Groth16 proofs that the Canary Score's
// surface term was computed by the published formula from the canary odds
// and depths on chain. Read straight from devnet.

import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { explorerAccount, explorerTx, recentProofs, RISK_VERIFIER, type RiskProof } from "@/lib/chain";
import { Card } from "./ui";

export function useRiskProofs() {
  return useQuery({ queryKey: ["risk-proofs"], queryFn: () => recentProofs(5), staleTime: 30_000, refetchInterval: 60_000, retry: 1 });
}

/** "Verified by ZK proof" link for a risk change at `slot`, if a proof covers it. */
export function ProofLink({ slot, proofs }: { slot: string; proofs?: RiskProof[] }) {
  const p = proofs?.find((x) => x.slot === slot);
  if (!p) return null;
  return (
    <a href={explorerTx(p.sig)} target="_blank" rel="noreferrer" className="mt-1 ml-3 inline-flex min-h-8 items-center gap-1 font-mono text-xs text-ink-2 hover:text-ink">
      <ShieldCheck className="size-3" aria-hidden /> Verified by ZK proof <ArrowUpRight className="size-3" aria-hidden />
    </a>
  );
}

export function ProofCard() {
  const q = useRiskProofs();
  const latest = q.data?.[0];
  return (
    <Card className="mt-4" title="Proof of Risk" right={<a href={explorerAccount(RISK_VERIFIER)} target="_blank" rel="noreferrer" className="tag-plain inline-flex items-center gap-1 hover:text-ink">verifier program <ArrowUpRight className="size-3" aria-hidden /></a>}>
      {q.isLoading ? (
        <div className="h-10 animate-pulse rounded bg-surface-3 motion-reduce:animate-none" />
      ) : latest ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm">
            <ShieldCheck className="size-4" aria-hidden />
            <span><span className="font-medium">Risk score verified by ZK proof.</span> <span className="text-ink-2">Surface term {(latest.scoreBps / 100).toFixed(2)}% at oracle slot {latest.slot}{latest.time ? `, ${new Date(latest.time * 1000).toLocaleString()}` : ""}.</span></span>
          </p>
          <a href={explorerTx(latest.sig)} target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center gap-1 font-mono text-xs text-ink-2 hover:text-ink">View proof transaction <ArrowUpRight className="size-3" aria-hidden /></a>
        </div>
      ) : (
        <p className="text-sm text-ink-3">{q.isError ? "Could not reach devnet to read proofs." : "No proof verified yet."}</p>
      )}
      <p className="mt-3 text-xs text-ink-3">A Groth16 proof, made with Noir and Sunspot, that the score was computed by the published formula from the canary odds and depths in the market&apos;s risk oracle. The verifier program rebuilds those inputs from the oracle account itself. <Link href="/docs/proof-of-risk" className="underline hover:text-ink">How it works</Link></p>
    </Card>
  );
}
