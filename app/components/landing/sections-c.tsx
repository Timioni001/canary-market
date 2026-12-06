"use client";

import Link from "next/link";
import { ArrowRight, ArrowUpRight, Bird, CandlestickChart, Check, History, Landmark, Minus, ShieldCheck, Activity, X } from "lucide-react";
import { useLive, useMarket } from "@/lib/live";
import { useChainLive, useRows, fp, INDEXER_URL } from "@/lib/indexer";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui-kit/accordion";
import { Mark } from "@/components/shell";
import { money, clock } from "@/lib/math";
import { PROGRAMS, REPO, SOURCES, TESTS, explorer } from "@/lib/site";
import { Section } from "./sections-a";

export function Products() {
  const items = [
    { icon: CandlestickChart, name: "Trade", line: "Perpetuals with risk limits that respond in real time", href: "/app/trade" },
    { icon: Bird, name: "Canaries", line: "Trade the probability of feed failure", href: "/app/canaries" },
    { icon: ShieldCheck, name: "Protect", line: "One tap hedges sized to your exposure", href: "/app/protect" },
    { icon: Landmark, name: "Vault", line: "Senior and junior tranches with automatic protection", href: "/app/vault" },
    { icon: Activity, name: "Risk Feed", line: "Every score change and limit change, public and timestamped", href: "/app/risk" },
    { icon: History, name: "Replay Lab", line: "Run historical incident patterns and compare outcomes", href: "/app/replay" },
  ];
  return (
    <Section eyebrow="Products" title="One risk loop, six ways to use it.">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((p) => (
          <Link key={p.name} href={p.href} className="card group flex items-start gap-4 p-5 transition-colors hover:border-line-2">
            <p.icon className="mt-0.5 size-6 shrink-0 text-ink" aria-hidden strokeWidth={1.7} />
            <div>
              <h3 className="flex items-center gap-1 font-semibold">{p.name} <ArrowRight className="size-4 opacity-0 transition-opacity group-hover:opacity-100" aria-hidden /></h3>
              <p className="mt-1 text-sm text-ink-2">{p.line}</p>
            </div>
          </Link>
        ))}
      </div>
    </Section>
  );
}

/** The six programs and the off-chain services, as one loop. */
export function Architecture() {
  const box = "fill-[var(--color-surface-2)] stroke-[var(--color-line-2)]";
  const label = "fill-[var(--color-ink)] text-[13px] font-semibold";
  const sub = "fill-[var(--color-ink-3)] text-[10px]";
  const B = ({ x, y, w = 190, t, s, accent = false }: { x: number; y: number; w?: number; t: string; s: string; accent?: boolean }) => (
    <g>
      <rect x={x} y={y} width={w} height={54} rx={12} className={accent ? "fill-[var(--color-canary-bg)] stroke-[var(--color-canary)]" : box} />
      <text x={x + 14} y={y + 23} className={label}>{t}</text>
      <text x={x + 14} y={y + 40} className={sub}>{s}</text>
    </g>
  );
  const A = ({ d }: { d: string }) => <path d={d} className="fill-none stroke-[var(--color-ink-3)]" strokeWidth={1.3} markerEnd="url(#arr)" />;
  return (
    <Section id="architecture" eyebrow="Architecture" title="Six programs. One risk loop.">
      <div className="card overflow-x-auto p-6">
        <svg viewBox="0 0 900 400" className="min-w-[760px]" role="img" aria-labelledby="arch-t arch-d">
          <title id="arch-t">Canary Markets architecture</title>
          <desc id="arch-d">Pyth and Switchboard feed the Oracle Aggregator. Canary pools settle on its reference. The Risk Controller reads canary odds and feed health and sets limits that the Perp Engine enforces. Protection buys canaries for traders, the vault and the insurance fund. Keepers registered in the Keeper Registry crank every step. The indexer and simulator sit off-chain.</desc>
          <defs>
            <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="fill-[var(--color-ink-3)]" /></marker>
          </defs>
          <B x={10} y={20} w={170} t="Pyth" s="trading feed" />
          <B x={10} y={110} w={170} t="Switchboard" s="reference price" />
          <B x={250} y={65} t="Oracle Aggregator" s="drift, gaps, windows" />
          <B x={500} y={20} t="Canary" s="pm-AMM drift markets" accent />
          <B x={500} y={130} t="Risk Controller" s="score to limits" />
          <B x={700} y={240} w={190} t="Perp Engine" s="order book, margin" />
          <B x={420} y={240} w={230} t="Protection" s="hedges, tranched vault, insurance" />
          <B x={250} y={330} w={260} t="Keeper Registry" s="staked keepers, rewards, slashing" />
          <B x={560} y={330} w={150} t="Indexer and API" s="REST, WebSocket" />
          <B x={730} y={330} w={160} t="Simulator" s="replay lab" />
          <A d="M180,47 L250,82" />
          <A d="M180,137 L250,102" />
          <A d="M440,82 L500,52" />
          <A d="M440,100 L500,150" />
          <A d="M595,74 L595,130" />
          <A d="M690,160 L790,240" />
          <A d="M500,62 C 465,110 462,200 480,240" />
          <A d="M700,268 L650,268" />
          <A d="M380,330 L380,119" />
        </svg>
        <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {PROGRAMS.map((p) => (
            <div key={p.name} className="text-sm"><span className="font-semibold">{p.name}.</span> <span className="text-ink-2">{p.line}</span></div>
          ))}
        </div>
        <div className="mt-6 flex flex-wrap gap-4 text-sm">
          <a href={`${REPO}#readme`} className="inline-flex items-center gap-1 text-ink-2 hover:text-ink" target="_blank" rel="noreferrer">Read the technical docs <ArrowUpRight className="size-4" aria-hidden /></a>
          <a href={REPO} className="inline-flex items-center gap-1 text-ink-2 hover:text-ink" target="_blank" rel="noreferrer">View the source on GitHub <ArrowUpRight className="size-4" aria-hidden /></a>
        </div>
      </div>
    </Section>
  );
}

export function Principles() {
  const items = [
    ["Independent settlement", "Canaries never settle on the feed they protect."],
    ["Controlled adjustment", "Smoothed, rate capped limits with hysteresis."],
    ["Full transparency", "Odds, scores and limits are public in real time."],
    ["Solvency first", "Invariants enforced by tests and fuzzing."],
    ["Permissionless", "Anyone can run keepers and get paid for honest work."],
  ];
  return (
    <Section eyebrow="Design principles" title="Five rules the protocol does not bend.">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {items.map(([t, d], i) => (
          <div key={t} className="card p-5">
            <div className="font-mono text-xs text-ink">0{i + 1}</div>
            <h3 className="mt-3 font-semibold">{t}</h3>
            <p className="mt-1 text-sm text-ink-2">{d}</p>
          </div>
        ))}
      </div>
    </Section>
  );
}

type Mk = "yes" | "no" | "part";
const MARK: Record<Mk, { icon: typeof Check; cls: string; sr: string }> = {
  yes: { icon: Check, cls: "text-ok", sr: "Yes" },
  no: { icon: X, cls: "text-ink-3", sr: "No" },
  part: { icon: Minus, cls: "text-warn", sr: "Partly" },
};

export function Comparison() {
  const cols = ["Sees risk before it lands", "Adjusts limits automatically", "Settles independently of the protected feed", "User level protection", "Fully on-chain and public"];
  const rows: [string, [Mk, string][]][] = [
    ["Canary Markets", [["yes", "Canary odds lead the feed"], ["yes", "Smoothed, rate capped"], ["yes", "Reference price"], ["yes", "One tap hedges"], ["yes", "Programs and data"]]],
    ["Typical perp DEX", [["no", "Static limits"], ["part", "Some scale margin with open interest"], ["no", "Uses the feed it trades on"], ["no", "None"], ["yes", "Usually"]]],
    ["DeFi insurance protocols", [["no", "Priced per policy"], ["no", "Not connected to the exchange"], ["part", "Claims voted after the fact"], ["yes", "Cover policies"], ["part", "Claims often off-chain"]]],
  ];
  return (
    <Section eyebrow="Comparison" title="How it compares.">
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[820px] text-sm">
          <caption className="sr-only">Canary Markets compared with typical perp exchanges and DeFi insurance</caption>
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className="px-5 py-4 text-left font-mono text-[11px] font-normal uppercase tracking-[0.08em] text-ink-3"><span className="sr-only">Approach</span></th>
              {cols.map((c) => <th key={c} scope="col" className="px-4 py-4 text-left font-mono text-[11px] font-normal uppercase tracking-[0.06em] text-ink-3">{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, cells], r) => (
              <tr key={name} className={`border-b border-line last:border-0 ${r === 0 ? "bg-surface-3" : ""}`}>
                <th scope="row" className="px-5 py-4 text-left font-semibold">{name}</th>
                {cells.map(([m, note], i) => {
                  const M = MARK[m];
                  return (
                    <td key={i} className="px-4 py-4 align-top">
                      <span className={`inline-flex items-center gap-1.5 ${M.cls}`}><M.icon className="size-4" aria-hidden /><span className="sr-only">{M.sr}.</span></span>
                      <span className="ml-1 text-ink-2">{note}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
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
        <Tile label="Insurance fund" value={doc?.exchange ? money(fp(doc.exchange.insurance) + (ins ? fp(ins.nav) : 0)) : m ? money(m.now.insurance) : "..."} note={doc?.exchange ? "Exchange fund plus its canary hedge vault" : simNote} />
        <Tile label="Canary volume · perp OI" value={volume !== null && oi !== null ? `${money(volume, 0)} · ${money(oi, 0)}` : m ? `n/a · ${money(m.now.open_interest, 0)}` : "..."} note={doc ? undefined : simNote} />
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

const FAQ = [
  ["Can someone push canary odds up just to cut leverage?", "Odds are weighted by liquidity depth, limit changes are rate capped and moving odds without depth has little effect. Pushing odds up also means buying YES at rising prices from everyone who disagrees, so the attempt costs money and pays nothing unless the feed really breaks."],
  ["Can a bad price liquidate me?", "No. A position is liquidated only if it is underwater at both the trading feed and the independent reference price. If the feed drifts 7% and your position is healthy at the reference, it stays open. Only genuinely unhealthy positions go through the liquidation waterfall."],
  ["What if the reference price fails too?", "The reference is checked for staleness and confidence on every update. If it is unavailable, the risk engine moves to a conservative state, and canaries whose windows have data gaps settle void at 0.50 rather than on a guess."],
  ["Why not just use a better oracle?", "Better oracles reduce failures. Canary Markets prices the failures that still happen and acts before they land."],
  ["Who buys canary protection?", "Traders hedging positions, liquidity providers, the vault itself and the insurance fund."],
  ["Why Solana?", "A risk surface that reprices continuously and limits that update every few seconds need fast, cheap transactions and parallel execution."],
  ["Is this live with real funds?", "Not yet. It runs on Solana devnet."],
];

export function Faq() {
  return (
    <Section id="faq" eyebrow="FAQ" title="The hard questions first.">
      <Accordion type="single" collapsible className="card px-6">
        {FAQ.map(([q, a]) => (
          <AccordionItem key={q} value={q}>
            <AccordionTrigger className="text-left text-base">{q}</AccordionTrigger>
            <AccordionContent className="text-[15px] leading-relaxed text-ink-2">{a}</AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </Section>
  );
}

export function Reading() {
  return (
    <Section eyebrow="Reading" title="Sources.">
      <ul className="divide-y divide-line rounded-[var(--radius-card)] border border-line">
        {SOURCES.map((s) => (
          <li key={s.id} id={`src-${s.id}`} className="scroll-mt-24">
            <a href={s.url} target="_blank" rel="noreferrer" className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 hover:bg-surface-2">
              <span className="text-[15px]">{s.title}</span>
              <span className="inline-flex items-center gap-1 font-mono text-xs text-ink-3">{s.publisher} · {s.date} <ArrowUpRight className="size-3" aria-hidden /></span>
            </a>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-xs text-ink-3">Figures for the SK Hynix incident come from independent on-chain analysis reported by these outlets; the venue has not confirmed them.</p>
    </Section>
  );
}

export function ClosingCta() {
  return (
    <section className="border-t border-line">
      <div className="mx-auto max-w-[1200px] px-5 py-24 text-center">
        <h2 className="mx-auto max-w-2xl font-display text-4xl font-semibold tracking-[-0.03em] md:text-6xl">Risk you can see. Protection you can buy.</h2>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link href="/app" className="pill-ink h-12 px-6 text-[15px]">Launch app <ArrowRight className="size-4" aria-hidden /></Link>
          <a href={`${REPO}#readme`} target="_blank" rel="noreferrer" className="pill-line h-12 px-6 text-[15px]">Read the docs</a>
        </div>
      </div>
    </section>
  );
}

export function Footer() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto grid max-w-[1200px] gap-8 px-5 py-12 md:grid-cols-[1.5fr_1fr]">
        <div>
          <div className="flex items-center gap-2.5"><Mark className="size-7" /><span className="font-display font-semibold">Canary Markets</span></div>
          <p className="mt-4 max-w-md text-xs leading-relaxed text-ink-3">Perpetuals and prediction markets carry risk of loss. Nothing here is financial advice. Canary Markets runs on Solana devnet with test tokens only; no real funds are at risk. Built for the Solana Perps and Prediction Markets hackathon.</p>
          <p className="mt-2 text-xs text-ink-3">Price charts use <a href="https://www.tradingview.com/" className="underline hover:text-ink" target="_blank" rel="noreferrer">TradingView</a> Lightweight Charts.</p>
        </div>
        <nav aria-label="Footer" className="grid grid-cols-2 gap-2 text-sm text-ink-2">
          <Link href="/app" className="hover:text-ink">Product</Link>
          <a href={`${REPO}#readme`} className="hover:text-ink" target="_blank" rel="noreferrer">Docs</a>
          <a href={REPO} className="hover:text-ink" target="_blank" rel="noreferrer">GitHub</a>
        </nav>
      </div>
    </footer>
  );
}
