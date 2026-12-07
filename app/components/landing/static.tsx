// Sections for the Under the hood page (/protocol) with no client state:
// rendered at build time and shipped as HTML, with no hydration work.

import Link from "next/link";
import { ArrowUpRight, Check, Minus, X } from "lucide-react";
import { PROGRAMS, REPO, SOURCES } from "@/lib/site";
import { Section } from "./section";

const WATERFALL = [
  { t: "Liquidation", s: "The book absorbs the position, a liquidator takes the rest." },
  { t: "Insurance fund", s: "Pays the remaining bad debt. Fed by 40% of trading fees." },
  { t: "Junior tranche", s: "The protection vault's first-loss capital." },
  { t: "Senior tranche", s: "Pays only once junior is wiped out." },
  { t: "Auto-deleveraging", s: "Last resort, and only 150 slots after the deficit opened." },
] as const;

/** U11: the loss waterfall, top to bottom. */
function Waterfall() {
  return (
    <div className="mt-8 border-t border-line pt-6">
      <h3 className="text-sm font-semibold">Who pays for bad debt</h3>
      <p className="mt-1 text-sm text-ink-2">Each step runs only once the one above it is used up. Steps 3 and 4 are one permissionless call.</p>
      <ol className="mt-4 grid gap-2 sm:grid-cols-5" aria-label="Loss waterfall">
        {WATERFALL.map((w, i) => (
          <li key={w.t} className="relative rounded-xl border border-line bg-surface-2 p-3 text-sm">
            <span className="font-mono text-xs text-ink-3">{i + 1}</span>
            <span className="mt-1 block font-semibold">{w.t}</span>
            <span className="mt-1 block text-ink-2">{w.s}</span>
          </li>
        ))}
      </ol>
      <Link href="/docs/clearing" className="mt-3 inline-flex items-center gap-1 text-sm text-ink-2 hover:text-ink">How clearing works <ArrowUpRight className="size-4" aria-hidden /></Link>
    </div>
  );
}

/** The seven programs and the off-chain services, as one loop. */
export function Architecture() {
  const box = "fill-[var(--color-surface-2)] stroke-[var(--color-line-2)]";
  const label = "fill-[var(--color-ink)] text-[13px] font-semibold";
  const sub = "fill-[var(--color-ink-3)] text-[10px]";
  const B = ({ x, y, w = 190, t, s, accent = false }: { x: number; y: number; w?: number; t: string; s: string; accent?: boolean }) => (
    <g>
      <rect x={x} y={y} width={w} height={54} rx={12} className={accent ? "fill-[var(--color-ink)] stroke-[var(--color-ink)]" : box} />
      <text x={x + 14} y={y + 23} className={accent ? "fill-[var(--color-bg)] text-[13px] font-semibold" : label}>{t}</text>
      <text x={x + 14} y={y + 40} className={accent ? "fill-[var(--color-bg)] text-[10px] opacity-75" : sub}>{s}</text>
    </g>
  );
  const A = ({ d }: { d: string }) => <path d={d} className="fill-none stroke-[var(--color-ink-3)]" strokeWidth={1.3} markerEnd="url(#arr)" />;
  return (
    <Section id="architecture" eyebrow="Architecture" title="Seven programs.| One risk loop.">
      <div className="card overflow-x-auto p-6">
        <svg viewBox="0 0 900 400" className="min-w-[760px]" role="img" aria-labelledby="arch-t arch-d">
          <title id="arch-t">Canary Markets architecture</title>
          <desc id="arch-d">Pyth and a stake-weighted median from staked publishers feed the Oracle Aggregator. Canary pools settle on its reference. The Risk Controller reads canary odds and feed health, sets limits that the Perp Engine enforces and publishes a risk oracle any program can read. Protection buys canaries for traders, the vault and the insurance fund, and its vault backstops bad debt before auto-deleveraging. Keepers registered in the Keeper Registry crank every step. A Groth16 verifier checks proofs of the score against the risk oracle. The indexer and simulator sit off-chain.</desc>
          <defs>
            <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="fill-[var(--color-ink-3)]" /></marker>
          </defs>
          <B x={10} y={20} w={170} t="Pyth" s="trading feed" />
          <B x={10} y={110} w={170} t="Staked publishers" s="reference median" />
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
        <Waterfall />
        <div className="mt-6 flex flex-wrap gap-4 text-sm">
          <Link href="/docs/architecture" className="inline-flex items-center gap-1 text-ink-2 hover:text-ink">Read the technical docs <ArrowUpRight className="size-4" aria-hidden /></Link>
          <Link href="/docs/proof-of-risk" className="inline-flex items-center gap-1 text-ink-2 hover:text-ink">Proof of Risk <ArrowUpRight className="size-4" aria-hidden /></Link>
          <Link href="/docs/private-positions" className="inline-flex items-center gap-1 text-ink-2 hover:text-ink">Private positions roadmap <ArrowUpRight className="size-4" aria-hidden /></Link>
          <a href={REPO} className="inline-flex items-center gap-1 text-ink-2 hover:text-ink" target="_blank" rel="noreferrer">View the source on GitHub <ArrowUpRight className="size-4" aria-hidden /></a>
        </div>
      </div>
    </Section>
  );
}

type Mk = "yes" | "no" | "part";

const MARK: Record<Mk, { icon: typeof Check; cls: string; sr: string }> = {
  yes: { icon: Check, cls: "text-ink", sr: "Yes" },
  no: { icon: X, cls: "text-ink-3", sr: "No" },
  part: { icon: Minus, cls: "text-ink-2", sr: "Partly" },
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
