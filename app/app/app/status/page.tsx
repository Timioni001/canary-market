"use client";

// System status. Every check here runs from your browser against public
// endpoints: Solana devnet RPC, the program accounts, Pyth's SOL/USD feed and,
// when configured, the indexer and keeper health endpoints.

import { useQuery } from "@tanstack/react-query";
import { CircleCheck, CircleDashed, TriangleAlert, RefreshCw } from "lucide-react";
import { PageHead } from "@/components/shell";
import { Card } from "@/components/ui";
import { PROGRAMS, explorer } from "@/lib/site";
import { RPC_URL, getAccounts, getSlot, parsePythPriceUpdate } from "@/lib/rpc";
import { INDEXER_URL, useChainLive } from "@/lib/indexer";

const KEEPER_URL = process.env.NEXT_PUBLIC_KEEPER_URL || "";
/** Pyth sponsored SOL/USD push feed (shard 0), same address on every cluster. */
const PYTH_SOL_USD = "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE";

type Level = "up" | "degraded" | "down" | "off";
const LEVEL: Record<Level, { label: string; Icon: typeof CircleCheck; cls: string }> = {
  up: { label: "Operational", Icon: CircleCheck, cls: "state state-0" },
  degraded: { label: "Degraded", Icon: TriangleAlert, cls: "state state-1" },
  down: { label: "Down", Icon: TriangleAlert, cls: "state state-3" },
  off: { label: "Not connected", Icon: CircleDashed, cls: "state state-0 border-dashed" },
};

function Badge({ level, label }: { level: Level; label?: string }) {
  const { label: base, Icon, cls } = LEVEL[level];
  return <span className={cls}><Icon className="size-3.5" aria-hidden strokeWidth={2.2} />{label ?? base}</span>;
}

function Row({ name, detail, level, loading, label }: { name: string; detail: React.ReactNode; level: Level; loading?: boolean; label?: string }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-4">
      <div className="min-w-0">
        <div className="font-medium">{name}</div>
        <div className="mt-0.5 text-sm text-ink-2">{loading ? "Checking…" : detail}</div>
      </div>
      {loading ? <span className="h-6 w-28 animate-pulse rounded-full bg-surface-3 motion-reduce:animate-none" aria-hidden /> : <Badge level={level} label={label} />}
    </li>
  );
}

const ago = (secs: number) => (secs < 90 ? `${Math.round(secs)}s ago` : secs < 5400 ? `${Math.round(secs / 60)} min ago` : `${(secs / 3600).toFixed(1)} h ago`);

async function json(url: string) {
  const r = await fetch(url, { cache: "no-store" });
  return { ok: r.ok, body: await r.json().catch(() => null) };
}

export default function Status() {
  const opts = { refetchInterval: 15_000, retry: 0 } as const;
  const rpc = useQuery({ queryKey: ["status", "rpc"], ...opts, queryFn: async () => { const t = performance.now(); const slot = await getSlot(); return { slot, ms: performance.now() - t }; } });
  const progs = useQuery({ queryKey: ["status", "programs"], ...opts, queryFn: () => getAccounts(PROGRAMS.map((p) => p.id)) });
  const pyth = useQuery({ queryKey: ["status", "pyth"], ...opts, queryFn: async () => { const [a] = await getAccounts([PYTH_SOL_USD]); return a ? parsePythPriceUpdate(a.data) : null; } });
  const indexer = useQuery({ queryKey: ["status", "indexer"], ...opts, enabled: !!INDEXER_URL, queryFn: () => json(`${INDEXER_URL}/health`) });
  const keeper = useQuery({ queryKey: ["status", "keeper"], ...opts, enabled: !!KEEPER_URL, queryFn: () => json(`${KEEPER_URL}/health`) });
  const { doc } = useChainLive();

  const now = Date.now() / 1000;
  const deployed = progs.data?.filter((a) => a?.executable).length ?? 0;
  const pythAge = pyth.data ? now - pyth.data.publishTime : null;
  const lagMs = indexer.data?.body?.lagMs as number | null | undefined;
  const keeperLast = keeper.data?.body?.lastLoop as number | undefined;
  const kinds = (keeper.data?.body?.kinds ?? {}) as Record<string, { ok: number; err: number; last?: number; lastError?: string }>;
  const agentKinds = Object.entries(kinds).filter(([k]) => k.startsWith("agent:"));
  const agentTrades = agentKinds.reduce((n, [, v]) => n + v.ok, 0);
  const agentLast = Math.max(0, ...agentKinds.map(([, v]) => v.last ?? 0));
  const proof = keeper.data?.body?.proof as { sig?: string; score?: number; at?: number; error?: string } | undefined;
  const tasks = Object.entries(kinds).filter(([k]) => !k.startsWith("agent:") && k !== "loop");

  const checks: { name: string; level: Level; loading?: boolean; label?: string; detail: React.ReactNode }[] = [
    {
      name: "Solana devnet RPC",
      loading: rpc.isLoading,
      level: rpc.isError ? "down" : rpc.data && rpc.data.ms > 2500 ? "degraded" : "up",
      detail: rpc.isError ? `Unreachable: ${new URL(RPC_URL).host}` : rpc.data ? <>Slot <span className="font-mono">{rpc.data.slot.toLocaleString("en-US")}</span> in {Math.round(rpc.data.ms)} ms</> : null,
    },
    {
      name: "Programs",
      loading: progs.isLoading,
      level: progs.isError ? "down" : deployed === PROGRAMS.length ? "up" : deployed > 0 ? "degraded" : "off",
      label: !progs.isError && deployed === 0 ? "Not deployed" : undefined,
      detail: progs.isError ? "Could not read program accounts." : `${deployed} of ${PROGRAMS.length} deployed on devnet`,
    },
    {
      name: "Trading feed (Pyth SOL/USD)",
      loading: pyth.isLoading,
      level: pyth.isError || !pyth.data ? "down" : (pythAge ?? 0) > 120 ? "degraded" : "up",
      detail: pyth.data ? <><span className="font-mono">${pyth.data.price.toFixed(2)}</span> ± {pyth.data.conf.toFixed(3)}, published {ago(pythAge ?? 0)}</> : "No price update account found.",
    },
    {
      name: "Reference feed (staked publishers)",
      level: doc?.markets[0]?.feed ? "up" : "off",
      detail: doc?.markets[0]?.feed ? <>Drift vs trading feed <span className="font-mono">{(doc.markets[0].feed.deviationBps / 100).toFixed(2)}%</span></> : "Read through the indexer once it is connected.",
    },
    {
      name: "Indexer",
      loading: !!INDEXER_URL && indexer.isLoading,
      level: !INDEXER_URL ? "off" : indexer.isError || !indexer.data?.ok ? "down" : lagMs != null && lagMs > 60_000 ? "degraded" : "up",
      detail: !INDEXER_URL ? "Not configured. Screens show the simulator and say so." : lagMs != null ? `Last ingest ${ago(lagMs / 1000)}` : "Waiting for the first event.",
    },
    {
      name: "Keeper",
      loading: !!KEEPER_URL && keeper.isLoading,
      level: !KEEPER_URL ? "off" : keeper.isError || !keeper.data?.ok ? "down" : "up",
      detail: !KEEPER_URL ? "Not configured." : keeperLast ? <>Last loop {ago(now - keeperLast / 1000)}, on a Cloudflare Durable Object. {tasks.reduce((n, [, v]) => n + v.ok, 0).toLocaleString("en-US")} tasks done since it started.</> : "No loop recorded yet.",
    },
    {
      name: "Trading agents",
      loading: !!KEEPER_URL && keeper.isLoading,
      level: !KEEPER_URL || !agentKinds.length ? "off" : agentLast && now - agentLast / 1000 < 900 ? "up" : "degraded",
      detail: !agentKinds.length ? "Not running." : <>{agentKinds.length} agents, {agentTrades.toLocaleString("en-US")} actions since start{agentLast ? `, last ${ago(now - agentLast / 1000)}` : ""}</>,
    },
    {
      name: "Proof of Risk prover",
      loading: !!KEEPER_URL && keeper.isLoading,
      level: !KEEPER_URL ? "off" : proof?.sig ? "up" : proof?.error ? "degraded" : "off",
      label: !proof?.sig && !proof?.error ? "Scheduled" : undefined,
      detail: proof?.sig && proof.at ? <>Last proof verified {ago(now - proof.at / 1000)} <a href={`https://explorer.solana.com/tx/${proof.sig}?cluster=devnet`} target="_blank" rel="noreferrer" className="underline hover:text-ink">on chain</a>. Runs every 3 hours.</> : proof?.error ? `Last attempt failed: ${proof.error.slice(0, 80)}` : "Runs every 3 hours on GitHub Actions and hands its proof to the keeper.",
    },
    {
      name: "Last risk update",
      level: doc ? (now - doc.at / 1000 > 120 ? "degraded" : "up") : "off",
      detail: doc ? <>Slot <span className="font-mono">{doc.slot.toLocaleString("en-US")}</span>, {ago(now - doc.at / 1000)}</> : "Read through the indexer once it is connected.",
    },
  ];

  const worst = checks.some((c) => c.level === "down") ? "down" : checks.some((c) => c.level === "degraded") ? "degraded" : checks.every((c) => c.level === "up") ? "up" : "partial";
  const headline = { up: "All systems operational", degraded: "Some systems degraded", down: "Some systems down", partial: "Devnet reachable. Live services not yet connected" }[worst];

  return (
    <>
      <PageHead tag="Status" title={headline} right={<button type="button" onClick={() => { void rpc.refetch(); void progs.refetch(); void pyth.refetch(); void indexer.refetch(); void keeper.refetch(); }} className="pill-line"><RefreshCw className="size-4" aria-hidden />Check again</button>}>
        These checks run from your browser against public endpoints and refresh every 15 seconds.
      </PageHead>
      <Card>
        <ul className="-my-4 divide-y divide-line" aria-live="polite">
          {checks.map((c) => <Row key={c.name} {...c} />)}
        </ul>
      </Card>
      {tasks.length > 0 && (
        <Card className="mt-4" title="Keeper tasks">
          <ul className="divide-y divide-line">
            {tasks.map(([k, v]) => (
              <li key={k} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm">
                <span className="font-medium capitalize">{k}</span>
                <span className="font-mono text-xs text-ink-2">{v.ok.toLocaleString("en-US")} ok · {v.err.toLocaleString("en-US")} failed{v.last ? ` · last ${ago(now - v.last / 1000)}` : ""}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card className="mt-4" title="Programs on devnet">
        <ul className="divide-y divide-line">
          {PROGRAMS.map((p, i) => {
            const a = progs.data?.[i];
            return (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
                <span className="font-medium">{p.name}</span>
                <span className="flex items-center gap-3">
                  <a href={explorer(p.id)} target="_blank" rel="noreferrer" className="font-mono text-xs text-ink-2 hover:text-ink hover:underline" translate="no">{p.id.slice(0, 6)}…{p.id.slice(-6)}</a>
                  {progs.isLoading ? <span className="h-6 w-24 animate-pulse rounded-full bg-surface-3 motion-reduce:animate-none" aria-hidden /> : <Badge level={a?.executable ? "up" : "off"} label={a?.executable ? "Deployed" : "Not deployed"} />}
                </span>
              </li>
            );
          })}
        </ul>
      </Card>
    </>
  );
}
