"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, Bird, CandlestickChart, Check, History, Landmark, ShieldCheck, Activity } from "lucide-react";
import { useLive, useMarket } from "@/lib/live";
import { useChainLive, useRows, fp, INDEXER_URL } from "@/lib/indexer";
import { StateBadge, heat } from "@/components/ui";
import { money, clock } from "@/lib/math";
import { PROGRAMS, REPO, TESTS, explorer } from "@/lib/site";
import { Section } from "./section";
import { voice } from "@/lib/reflexes";

const PRODUCTS = [
  { id: "trade", icon: CandlestickChart, name: "Trade", title: "Perps with limits that move first.", href: "/app/trade",
    points: ["Order book with crank-matched fills", "Max leverage set live by Reflexes", "A plain reason every time a limit changes", "Liquidation only when the reference agrees"] },
  { id: "canaries", icon: Bird, name: "Instinct", title: "The brain that senses a bad price.", href: "/app/instinct",
    points: ["Nine Signals per perp: 2, 5 and 10% drift", "Windows of 15 minutes, 1 hour and 4 hours", "Settles on an independent reference", "Reflexes tighten limits when it rises"] },
  { id: "protect", icon: ShieldCheck, name: "Protect", title: "Cover your position in one tap.", href: "/app/protect",
    points: ["Prices your loss if the feed breaks", "Buys the cheapest basket that covers it", "Re-checked by the program on-chain", "A plain payout line before you confirm"] },
  { id: "vault", icon: Landmark, name: "Vault", title: "Liquidity that protects itself.", href: "/app/vault",
    points: ["Senior and junior tranches", "Buys Canary Shield when risk climbs", "Budget capped per epoch", "Insurance fund is hedged too"] },
  { id: "risk", icon: Activity, name: "Risk Feed", title: "Every decision, in public.", href: "/app/risk",
    points: ["Score, state and every Reflex", "Each entry links to its transaction", "Streamed live from the indexer", "Nothing about the engine is hidden"] },
  { id: "replay", icon: History, name: "Replay Lab", title: "Rerun the incidents.", href: "/app/replay",
    points: ["Four incident patterns", "Same seed, Canary off and on", "Bad debt, false liquidations, drawdown", "Charts you can scrub"] },
] as const;

type ProductId = (typeof PRODUCTS)[number]["id"];

/** A phone frame with a small, real-data preview of each product. */
function Phone({ id }: { id: ProductId }) {
  const m = useMarket("SOL-PERP");
  const now = m?.now;
  const mark = now ? now.trading * m!.scale : 0;
  const row = (l: string, r: ReactNode, k?: string) => (
    <div key={k ?? l} className="flex items-center justify-between border-b border-line py-2.5 text-[13px] last:border-0"><span className="text-ink-2">{l}</span><span className="font-mono">{r}</span></div>
  );
  let body: ReactNode = <div className="h-40 animate-pulse rounded-xl bg-surface-3 motion-reduce:animate-none" />;
  if (now) {
    if (id === "trade") body = (
      <>
        <div className="text-[11px] text-ink-3">SOL-PERP</div>
        <div className="font-display text-3xl font-semibold">${mark.toFixed(2)}</div>
        <div className="mt-2"><StateBadge state={now.state} /></div>
        <div className="mt-4">{row("Max leverage", `${now.max_leverage.toFixed(1)}x`)}{row("Margin", `${now.margin_mult.toFixed(2)}x`)}{row("Mode", now.reduce_only ? "Reduce-only" : "Open")}</div>
        <div className="mt-4 grid grid-cols-2 gap-2"><div className="rounded-full bg-ink py-2 text-center text-[13px] font-semibold text-bg">Long</div><div className="rounded-full border border-line-2 py-2 text-center text-[13px] font-semibold">Short</div></div>
      </>
    );
    if (id === "canaries") body = (
      <>
        <div className="text-[13px] text-ink-2">SOL feed signal: a 5% bad price within 1h</div>
        <div className="mt-2 font-display text-4xl font-semibold">{Math.round(now.surface[4] * 100)}% chance</div>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-ink p-3 text-bg"><div className="text-[10px] uppercase opacity-70">Yes</div><div className="font-mono text-sm">{(now.surface[4] * 100).toFixed(1)}¢</div></div>
          <div className="rounded-xl border border-line-2 p-3"><div className="text-[10px] uppercase text-ink-3">No</div><div className="font-mono text-sm">{((1 - now.surface[4]) * 100).toFixed(1)}¢</div></div>
        </div>
        <div className="mt-3 grid grid-cols-3 gap-1">{now.surface.map((p, k) => <div key={k} className="h-6 rounded-md" style={{ background: heat(p) }} />)}</div>
      </>
    );
    if (id === "protect") body = (
      <>
        <div className="text-[11px] text-ink-3">10x long · $20,000</div>
        <div className="mt-1 font-display text-2xl font-semibold leading-tight">Lose about $1,000 if the feed breaks.</div>
        <div className="mt-1 text-[13px] text-ink-2">Cover 80% of it.</div>
        <div className="mt-4">{row("2% · 1h", `${(now.surface[1] * 100).toFixed(0)}%`)}{row("5% · 1h", `${(now.surface[4] * 100).toFixed(0)}%`)}{row("10% · 1h", `${(now.surface[7] * 100).toFixed(0)}%`)}</div>
        <div className="mt-4 rounded-full bg-ink py-2.5 text-center text-[13px] font-semibold text-bg">Protect</div>
      </>
    );
    if (id === "vault") body = (
      <>
        <div className="text-[11px] text-ink-3">Protection vault</div>
        <div className="font-display text-3xl font-semibold">{money(now.vault_equity, 0)}</div>
        <div className="mt-4">{row("Senior tranche", "first paid")}{row("Junior tranche", "first loss")}{row("Insurance", money(now.insurance, 0))}{row("Auto-protect", now.state >= 1 ? "active" : "standby")}</div>
      </>
    );
    if (id === "risk") body = (
      <ol className="relative ml-1 border-l border-line">
        {(m!.events.slice(-4).reverse()).map((e, k) => (
          <li key={k} className="relative ml-4 py-2"><span className="absolute -left-[21px] top-3.5 size-2 rounded-full bg-ink" /><div className="font-mono text-[10px] text-ink-3">{clock(e.t)}</div><div className="text-[12px] leading-snug text-ink-2">{voice(e)}</div></li>
        ))}
        {m!.events.length === 0 && <li className="ml-4 py-2 text-[12px] text-ink-3">No events yet.</li>}
      </ol>
    );
    if (id === "replay") body = (
      <>
        <div className="text-[11px] text-ink-3">Single bad print</div>
        <div className="mt-2 grid grid-cols-2 gap-2 text-center">
          <div className="rounded-xl border border-line-2 p-3"><div className="text-[10px] uppercase text-ink-3">Off</div><div className="font-display text-xl font-semibold">151</div><div className="text-[10px] text-ink-3">false liqs</div></div>
          <div className="rounded-xl bg-ink p-3 text-bg"><div className="text-[10px] uppercase opacity-70">On</div><div className="font-display text-xl font-semibold">0</div><div className="text-[10px] opacity-70">false liqs</div></div>
        </div>
        <div className="mt-3">{row("Bad debt off", "$1.70M")}{row("Bad debt on", "$0")}</div>
      </>
    );
  }
  return (
    <div className="mx-auto w-[260px] rounded-[2.6rem] border-[7px] border-ink bg-bg p-1.5 shadow-[0_30px_60px_-20px_rgb(0_0_0/0.35)]">
      <div className="relative h-[480px] overflow-hidden rounded-[2rem] bg-bg px-4 pt-9">
        <div className="absolute left-1/2 top-2 h-5 w-20 -translate-x-1/2 rounded-full bg-ink" />
        <div className="absolute inset-x-4 top-2.5 flex justify-between font-mono text-[10px] font-semibold"><span>9:41</span><span>5G</span></div>
        <div className="mt-3">{body}</div>
        <div className="absolute bottom-2 left-1/2 h-1 w-24 -translate-x-1/2 rounded-full bg-ink/80" />
      </div>
    </div>
  );
}

export function Products() {
  const [tab, setTab] = useState<ProductId>("protect");
  const p = PRODUCTS.find((x) => x.id === tab)!;
  return (
    <Section eyebrow="Products" title="One risk loop,| six ways to use it.">
      <div className="flex justify-center">
        <div className="seg max-w-full overflow-x-auto" role="tablist" aria-label="Products">
          {PRODUCTS.map((x) => (
            <button key={x.id} role="tab" id={`tab-${x.id}`} aria-controls="product-panel" aria-selected={tab === x.id} onClick={() => setTab(x.id)} className="whitespace-nowrap !px-4 !py-2 !text-sm">{x.name}</button>
          ))}
        </div>
      </div>
      <div id="product-panel" role="tabpanel" aria-labelledby={`tab-${p.id}`} className="card mt-8 grid items-center gap-10 overflow-hidden p-8 md:grid-cols-[1fr_auto] md:p-12">
        <div>
          <p.icon className="size-7" aria-hidden strokeWidth={1.6} />
          <h3 className="mt-5 max-w-md font-display text-3xl font-semibold tracking-tight md:text-4xl">{p.title}</h3>
          <ul className="mt-6 space-y-3">
            {p.points.map((t) => (
              <li key={t} className="flex items-center gap-3 text-[15px] text-ink-2"><Check className="size-4 shrink-0 text-ink" aria-hidden />{t}</li>
            ))}
          </ul>
          <Link href={p.href} className="pill-ink mt-8">Open {p.name} <ArrowRight className="size-4" aria-hidden /></Link>
        </div>
        <Phone id={p.id} />
      </div>
    </Section>
  );
}

export function Proof() {
  const { doc, source } = useChainLive();
  const m = useMarket("SOL-PERP");
  const { markets, idx } = useLive();
  const feed = useRows<{ slot: number; old_value: string; new_value: string; risk_market: string; sig: string }>("/risk/feed", { field: "state", limit: "10" });
  const STATES = ["Normal", "Elevated", "Critical", "Halted"];
  const sim = markets.find((x) => x.symbol === "SOL-PERP");
  const simEvents = sim ? sim.replay.on.events.filter((e) => e.kind === "state" && e.t <= (sim.replay.on.samples[Math.min(idx, sim.replay.on.samples.length - 1)]?.t ?? 0)).slice(-10).reverse() : [];

  const lp = doc?.vaults.find((v) => v.kind === 0);
  const ins = doc?.vaults.find((v) => v.kind === 1);
  const volume = doc ? doc.markets.reduce((a, mk) => a + (mk.risk?.cells.flat().reduce((b, c) => b + Number(c?.volume ?? 0) / 1e6, 0) ?? 0), 0) : null;
  const oi = doc ? doc.markets.reduce((a, mk) => a + (fp(mk.oiLong) + fp(mk.oiShort)) * fp(mk.mark), 0) : null;

  const Tile = ({ label, value, note }: { label: string; value: string; note?: string }) => (
    <div className="card p-5">
      <div className="tag-plain">{label}</div>
      <div className="mt-2 font-display text-3xl font-semibold">{value}</div>
      {note && <div className="mt-1 text-xs text-ink-3">{note}</div>}
    </div>
  );
  const simNote = "Simulation until the indexer is connected";
  return (
    <Section id="proof" eyebrow="Proof" title="Check it on-chain." intro="Program IDs, balances and the risk history come straight from Solana devnet through the indexer. Devnet only: no real funds.">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {lp ? (
          <>
            <Tile label="Vault, senior tranche" value={money(fp(lp.senior))} />
            <Tile label="Vault, junior tranche" value={money(fp(lp.junior))} />
          </>
        ) : (
          <>
            <Tile label="Vault equity" value={m ? money(m.now.vault_equity) : "..."} note={simNote} />
            <Tile label="Senior · junior tranches" value="On deploy" note="Read from the vault account once live on devnet" />
          </>
        )}
        <Tile label="Insurance fund" value={doc?.exchange ? money(fp(doc.exchange.insurance) + (ins ? fp(ins.nav) : 0)) : m ? money(m.now.insurance) : "..."} note={doc?.exchange ? "Exchange fund plus its Shield hedge vault" : simNote} />
        <Tile label="Signal volume · perp OI" value={volume !== null && oi !== null ? `${money(volume, 0)} · ${money(oi, 0)}` : m ? `n/a · ${money(m.now.open_interest, 0)}` : "..."} note={doc ? undefined : simNote} />
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <div className="card p-5">
          <h3 className="tag">Programs on devnet</h3>
          <ul className="mt-4 space-y-2">
            {PROGRAMS.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 text-sm">
                <span>{p.name}</span>
                <a href={explorer(p.id)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 truncate font-mono text-xs text-ink-2 hover:text-ink">{p.id.slice(0, 6)}...{p.id.slice(-6)} <ArrowUpRight className="size-3 shrink-0" aria-hidden /></a>
              </li>
            ))}
          </ul>
          <div className="mt-5 border-t border-line pt-4 text-sm text-ink-2">
            <div className="flex justify-between"><span>Unit and integration tests (Rust)</span><span className="font-mono text-ink">{TESTS.rust}</span></div>
            <div className="mt-1 flex justify-between"><span>Off-chain and UI tests (TypeScript)</span><span className="font-mono text-ink">{TESTS.ts}</span></div>
            <div className="mt-1 flex justify-between"><span>Property test suites (solvency invariants)</span><span className="font-mono text-ink">{TESTS.propertySuites}</span></div>
            <div className="mt-1 flex justify-between"><span>Fuzzing</span><span className="font-mono text-ink">{TESTS.fuzzTargets}</span></div>
            <a href={REPO} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-xs hover:text-ink">Source and test suite <ArrowUpRight className="size-3" aria-hidden /></a>
          </div>
        </div>
        <div className="card p-5">
          <h3 className="tag">Last 10 risk state changes</h3>
          <ol className="mt-4 space-y-2 text-sm">
            {source === "chain" && feed.data?.length
              ? feed.data.map((r) => (
                  <li key={r.sig} className="flex items-center justify-between gap-3">
                    <span>{STATES[Number(r.old_value)]} to {STATES[Number(r.new_value)]}</span>
                    <a className="font-mono text-xs text-ink-3 hover:text-ink" href={`https://explorer.solana.com/tx/${r.sig}?cluster=devnet`} target="_blank" rel="noreferrer">slot {r.slot}</a>
                  </li>
                ))
              : simEvents.length
                ? simEvents.map((e) => (
                    <li key={e.t} className="flex items-center justify-between gap-3"><span>{e.text.replace("->", "to")}</span><span className="font-mono text-xs text-ink-3">t {clock(e.t)}</span></li>
                  ))
                : <li className="text-ink-3">No state changes yet. The market has stayed Normal{INDEXER_URL ? "" : " in this simulation run"}.</li>}
          </ol>
          {source !== "chain" && <p className="mt-4 text-xs text-ink-3">{simNote}.</p>}
        </div>
      </div>
    </Section>
  );
}
