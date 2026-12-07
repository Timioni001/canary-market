"use client";

// Proof of solvency (U4). The keeper posts a Merkle root of every account's
// balance on chain with the total owed; the API Worker publishes the leaves.
// "Verify my balance" rebuilds the root in this browser from those leaves,
// checks it against the root on chain and finds the wallet's own leaves.
// Nothing has to be trusted except the chain.

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, ShieldCheck } from "lucide-react";
import { readSolvencyRoot, coverage, explorerAccount, SOLVENCY_ROOT, type SolvencyRoot } from "@/lib/chain";
import { buildTree, proof, verify, sortLeaves, type Leaf } from "@/lib/merkle";
import { API_URL } from "@/lib/api";
import { useWallet } from "./wallet";
import { Card, Stat } from "./ui";

const units = (x: bigint) => `$${(Number(x) / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ago = (ts: number) => {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  return s < 120 ? `${s} s ago` : s < 7200 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
};

export function useSolvencyRoot() {
  return useQuery({ queryKey: ["solvency-root"], queryFn: readSolvencyRoot, refetchInterval: 60_000, retry: 1 });
}

/** Metrics page: the latest root, the collateral to liabilities ratio and the time of the last proof. */
export function SolvencyCard() {
  const { data, isLoading } = useSolvencyRoot();
  return (
    <Card title="Proof of solvency" right={<a href={explorerAccount(SOLVENCY_ROOT)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-[11px] text-ink-3 hover:text-ink">on chain <ArrowUpRight className="size-3" aria-hidden /></a>}>
      {isLoading ? <div className="h-24 animate-pulse rounded-xl bg-surface-2 motion-reduce:animate-none" /> : !data ? (
        <p className="text-sm text-ink-2">No proof posted yet. Once the exchange is live, a staked keeper posts a Merkle root of every balance every ten minutes, and each user can check their own.</p>
      ) : <RootStats r={data} />}
    </Card>
  );
}

function RootStats({ r }: { r: SolvencyRoot }) {
  const c = coverage(r);
  return (
    <>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Stat label="Collateral / liabilities" value={c === null ? "nothing owed" : `${c.toFixed(3)}x`} sub="vault over what traders are owed" />
        <Stat label="Vault" value={units(r.vaultBalance)} sub="read on chain" />
        <Stat label="Liabilities" value={units(r.liabilities > 0n ? r.liabilities : 0n)} sub={`${r.nAccounts} balances in the tree`} />
        <Stat label="Last proof" value={ago(r.postedTs)} sub={`#${r.seq.toString()} at slot ${r.postedSlot.toString()}`} />
      </div>
      <p className="mt-4 break-all font-mono text-[11px] text-ink-3">root {r.root}</p>
    </>
  );
}

type Result =
  | { ok: true; found: { leaf: Leaf; steps: number }[] }
  | { ok: false; reason: string };

async function check(owner: string, onChain: SolvencyRoot): Promise<Result> {
  if (!API_URL) return { ok: false, reason: "The published balance list is not configured on this site." };
  const r = await fetch(`${API_URL}/solvency`);
  if (r.status === 404) return { ok: false, reason: "No balance list has been published yet." };
  if (!r.ok) return { ok: false, reason: `The balance list could not be loaded (HTTP ${r.status}).` };
  const pub = (await r.json()) as { leaves: { kind: number; account: string; owner: string; amount: string }[] };
  const leaves: Leaf[] = pub.leaves.map((l) => ({ ...l, amount: BigInt(l.amount) }));
  const tree = await buildTree(leaves);
  if (tree.root !== onChain.root) return { ok: false, reason: "The published list does not hash to the root on chain. It may be from another snapshot; try again in a minute." };
  const sorted = sortLeaves(leaves);
  const found: { leaf: Leaf; steps: number }[] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].owner !== owner) continue;
    const path = await proof(leaves, i);
    if (!(await verify(sorted[i], path, onChain.root))) return { ok: false, reason: "A proof did not verify." };
    found.push({ leaf: sorted[i], steps: path.length });
  }
  return { ok: true, found };
}

/** Portfolio: rebuild the root and find this wallet's balances in it. */
export function VerifyBalance() {
  const { address } = useWallet();
  const root = useSolvencyRoot();
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Result | null>(null);
  const run = async () => {
    if (!address || !root.data) return;
    setBusy(true);
    try {
      setRes(await check(address, root.data));
    } catch (e) {
      setRes({ ok: false, reason: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="Verify my balance" right={<ShieldCheck className="size-4 text-ink-3" aria-hidden />}>
      <p className="text-sm text-ink-2">Rebuilds the solvency tree in your browser and checks that your on-chain balances are in the root the keeper posted.</p>
      <button type="button" onClick={run} disabled={!address || !root.data || busy} className="pill-line mt-4 disabled:cursor-not-allowed disabled:opacity-40">
        {!address ? "Connect a wallet" : !root.data ? "No proof posted yet" : busy ? "Checking…" : "Verify my balance"}
      </button>
      {res && (
        <div role="status" className="mt-4 rounded-xl border border-line bg-surface-2 p-4 text-sm">
          {!res.ok ? <p className="text-ink-2">{res.reason}</p> : res.found.length === 0 ? (
            <p className="text-ink-2">The tree checks out against the chain. This wallet had no balance in the last snapshot.</p>
          ) : (
            <>
              <p className="font-medium">Verified. Your balances are in the posted root.</p>
              <ul className="mt-2 space-y-1 font-mono text-xs text-ink-2">
                {res.found.map((f) => <li key={f.leaf.account}>{f.leaf.kind === 0 ? "Trading account" : "Vault position"} {units(f.leaf.amount)} · proof of {f.steps} hashes</li>)}
              </ul>
            </>
          )}
        </div>
      )}
    </Card>
  );
}
