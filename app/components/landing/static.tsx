// Landing sections with no client state: rendered once on the server and
// shipped as HTML, so they add no JavaScript and no hydration work. The
// interactive sections live in sections-a, sections-b and sections-c.

import Link from "next/link";
import { ArrowRight, ArrowUpRight, Bird, Check, Minus, Radar, SlidersHorizontal, X } from "lucide-react";
import { STATE_FILL, STATE_ICON, heat } from "@/components/ui";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui-kit/accordion";
import { Marquee } from "@/components/ui-kit/marquee";
import { PROBLEM_STATS, PROGRAMS, REPO, SOURCES } from "@/lib/site";
import { Section } from "./section";
import { Waitlist } from "@/components/waitlist";
import { API_ENABLED } from "@/lib/api";

export function BuiltWith() {
  const items = [
    ["Solana", "settlement"],
    ["Pyth", "trading feed"],
    ["Switchboard", "reference price"],
    ["pm-AMM", "canary market maker"],
    ["Anchor", "programs"],
    ["Helius", "RPC and webhooks"],
  ];
  return (
    <section className="border-y border-line" aria-label="Built with">
      <div className="mx-auto flex max-w-[1200px] items-center gap-6 px-5 py-5">
        <span className="tag-plain shrink-0">Built with</span>
        <div className="relative min-w-0 flex-1 [mask-image:linear-gradient(to_right,transparent,black_8%,black_92%,transparent)]">
          <Marquee pauseOnHover repeat={3} className="[--duration:36s] [--gap:3.5rem] p-0">
            {items.map(([n, d]) => (
              <span key={n} className="flex items-baseline gap-2 whitespace-nowrap">
                <span className="font-display text-xl font-semibold tracking-tight">{n}</span>
                <span className="font-mono text-[11px] text-ink-3">{d}</span>
              </span>
            ))}
          </Marquee>
        </div>
      </div>
    </section>
  );
}

const TIMELINE = [
  "A thin market or a single bad print moves the feed",
  "Mark price follows the feed",
  "Margin checks fail across hundreds of accounts at once",
  "Liquidations cascade and the vault takes the remainder",
  "Auto-deleveraging closes profitable traders to cover the gap",
];

export function Problem() {
  return (
    <Section id="problem" eyebrow="The problem" title="Every perp exchange trusts| a single number." intro="Liquidations, funding and margin all depend on the price feed. When that feed prints a bad price, the engine acts on it instantly. Traders are liquidated at prices that never really traded and the vault absorbs the loss. Static risk limits cannot see it coming.">
      <ol className="grid gap-px overflow-hidden rounded-[var(--radius-card)] border border-line bg-line md:grid-cols-5" aria-label="How an oracle incident unfolds">
        {TIMELINE.map((t, i) => (
          <li key={t} className="relative bg-surface p-5">
            <div className="flex items-center gap-2">
              <span className={`grid size-7 place-items-center rounded-full font-mono text-xs ${i < 2 ? "border border-line-2 text-ink-2" : "bg-ink text-bg"}`}>{i + 1}</span>
            </div>
            <p className="mt-4 text-[15px] leading-snug">{t}</p>
          </li>
        ))}
      </ol>
      <div className="mt-10 grid gap-6 md:grid-cols-3">
        {PROBLEM_STATS.map((s) => {
          const src = SOURCES.find((x) => x.id === s.source)!;
          return (
            <a key={s.value} href={`#src-${s.source}`} className="group block border-l-2 border-ink pl-5">
              <div className="font-display text-5xl font-semibold tracking-tight">{s.value}</div>
              <p className="mt-2 text-sm leading-relaxed text-ink-2">{s.label}</p>
              <p className="mt-2 inline-flex items-center gap-1 font-mono text-[11px] text-ink-3 group-hover:text-ink">{src.publisher}, {src.date} <ArrowUpRight className="size-3" aria-hidden /></p>
            </a>
          );
        })}
      </div>
    </Section>
  );
}

// From canary_math::controller::ControllerParams::default_perp.
export const LADDER = [
  { name: "Normal", score: "below 25", effect: "Up to 20x leverage. Full position and open interest limits." },
  { name: "Elevated", score: "25 to 50", effect: "Leverage steps down toward 8x. Limits shrink to 60%. Margin rises up to 1.25x." },
  { name: "Critical", score: "50 to 80", effect: "Leverage steps down toward 3x. Limits shrink to 30%. Liquidations need extra confirmation." },
  { name: "Halted", score: "above 80", effect: "Reduce only. You can close or shrink positions but not open new risk." },
];

/** Step 1 visual: a fanned stack of canary cards, darkest on top. */
function CanaryStack() {
  const cards = [
    { q: "> 10% in 4h", p: "4%", bg: "bg-surface-3 text-ink", rot: "-rotate-3", x: "translate-x-3" },
    { q: "> 5% in 1h", p: "26%", bg: "bg-line-2 text-ink", rot: "rotate-2", x: "-translate-x-2" },
    { q: "> 2% in 1h", p: "37%", bg: "bg-ink-3 text-bg", rot: "-rotate-1", x: "translate-x-1" },
    { q: "> 2% in 15m", p: "6%", bg: "bg-ink text-bg", rot: "rotate-2", x: "-translate-x-1" },
  ];
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center px-8">
      {cards.map((c, k) => (
        <div key={c.q} className={`-mt-6 first:mt-0 w-full max-w-[260px] rounded-2xl px-4 py-3 shadow-[0_6px_20px_rgb(0_0_0/0.12)] ${c.bg} ${c.rot} ${c.x}`} style={{ zIndex: k }}>
          <div className="flex items-baseline justify-between">
            <span className="font-display text-lg font-semibold">{c.p}</span>
            <span className="font-mono text-[10px] uppercase tracking-wider opacity-80">YES</span>
          </div>
          <div className="font-mono text-[11px] opacity-80">{c.q}</div>
        </div>
      ))}
    </div>
  );
}

/** Step 2 visual: surface cells feeding one score. */
function ScoreVisual() {
  const cells = [0.06, 0.37, 0.65, 0.01, 0.03, 0.26, 0.01, 0.02, 0.04];
  return (
    <div className="absolute inset-0 flex items-center justify-center gap-6 px-6">
      <div className="grid grid-cols-3 gap-1.5">
        {cells.map((p, k) => <div key={k} className="size-9 rounded-lg border border-line" style={{ background: heat(p) }} />)}
      </div>
      <svg width="40" height="12" viewBox="0 0 40 12" className="text-ink-3"><path d="M0 6h34m-5-5 6 5-6 5" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
      <div className="grid size-24 place-items-center rounded-full border-[6px] border-ink bg-bg text-center">
        <div><div className="font-display text-2xl font-semibold leading-none">31</div><div className="mt-1 font-mono text-[9px] uppercase tracking-wider text-ink-3">score</div></div>
      </div>
    </div>
  );
}

/** Step 3 visual: max leverage stepping down through the states. */
function LeverageSteps() {
  const bars = [20, 18, 15, 12, 8, 6, 3, 2];
  return (
    <div className="absolute inset-x-6 bottom-6 top-8 flex items-end gap-2">
      {bars.map((v, k) => (
        <div key={k} className="flex flex-1 flex-col items-center gap-1.5">
          <span className="font-mono text-[10px] text-ink-3">{v}x</span>
          <div className={`w-full rounded-md ${k < 2 ? "bg-line-2" : k < 5 ? "bg-ink-3" : "bg-ink"}`} style={{ height: `${v * 6}px` }} />
        </div>
      ))}
    </div>
  );
}

export function HowItWorks() {
  const steps = [
    { icon: Bird, title: "Canaries price feed risk.", body: "Each perp market has a grid of canaries. Each asks whether the price feed will drift beyond a threshold within a time window, for example 5% within one hour." },
    { icon: Radar, title: "The risk engine reads the surface.", body: "Canary odds across all thresholds and windows form a live risk surface. The engine turns it into one feed risk score, weighted by liquidity depth so thin markets carry little weight." },
    { icon: SlidersHorizontal, title: "Limits adjust automatically.", body: "As the score rises, max leverage and position limits tighten through four states. Changes are smoothed and rate capped so traders are never whipsawed." },
  ];
  return (
    <Section id="how" eyebrow="How it works" title="Let the market price the risk.| Let the exchange act on it.">
      <ol className="grid gap-5 md:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title} className="card overflow-hidden">
            <div className="relative h-52 overflow-hidden border-b border-line bg-surface-2" aria-hidden>
              {i === 0 ? <CanaryStack /> : i === 1 ? <ScoreVisual /> : <LeverageSteps />}
            </div>
            <div className="p-6">
              <div className="flex items-center justify-between">
                <s.icon className="size-5 text-ink" aria-hidden strokeWidth={1.7} />
                <span className="font-mono text-xs text-ink-3">0{i + 1}</span>
              </div>
              <h3 className="mt-4 font-display text-xl font-semibold">{s.title}</h3>
              <p className="mt-2 text-[15px] leading-relaxed text-ink-2">{s.body}</p>
            </div>
          </li>
        ))}
      </ol>
      <div className="mt-8 grid gap-px overflow-hidden rounded-[var(--radius-card)] border border-line bg-line md:grid-cols-4" role="list" aria-label="Risk states">
        {LADDER.map((l, i) => {
          const Icon = STATE_ICON[i];
          return (
            <div key={l.name} role="listitem" className="bg-surface p-5">
              <div className={`mb-4 h-1 rounded-full ${STATE_FILL[i]}`} aria-hidden />
              <div className="flex items-center gap-2 font-semibold"><Icon className="size-4" aria-hidden />{l.name}</div>
              <div className="mt-1 font-mono text-[11px] text-ink-3">risk score {l.score}</div>
              <p className="mt-3 text-sm leading-relaxed text-ink-2">{l.effect}</p>
            </div>
          );
        })}
      </div>
      <div className="mt-8 grid gap-4 md:grid-cols-2">
        <div className="card p-6">
          <h3 className="font-display text-lg font-semibold">No liquidation on a bad price</h3>
          <p className="mt-2 text-[15px] leading-relaxed text-ink-2">A position is liquidated only if it is underwater at both the trading feed and the independent reference price. If the trading feed drifts 7%, positions that are healthy at the reference are not liquidated. Only genuinely unhealthy positions go through the liquidation waterfall.</p>
        </div>
        <div className="card p-6">
          <h3 className="font-display text-lg font-semibold">Reference failover</h3>
          <p className="mt-2 text-[15px] leading-relaxed text-ink-2">When the trading feed moves too far from the independent reference, the exchange prices margin, orders and liquidations from the reference until the two agree again.</p>
        </div>
      </div>
    </Section>
  );
}

/** The six programs and the off-chain services, as one loop. */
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
    <Section id="architecture" eyebrow="Architecture" title="Six programs.| One risk loop.">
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

export function Principles() {
  const items = [
    ["Independent settlement", "Canaries never settle on the feed they protect."],
    ["Controlled adjustment", "Smoothed, rate capped limits with hysteresis."],
    ["Full transparency", "Odds, scores and limits are public in real time."],
    ["Solvency first", "Invariants enforced by tests and fuzzing."],
    ["Permissionless", "Anyone can run keepers and get paid for honest work."],
  ];
  return (
    <Section eyebrow="Design principles" title="Five rules| the protocol does not bend.">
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
    <Section id="faq" eyebrow="FAQ" title="The hard questions| first.">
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
    <section className="relative overflow-hidden border-t border-line">
      <div className="dot-matrix pointer-events-none absolute inset-0 [mask-image:radial-gradient(ellipse_at_center,black_10%,transparent_70%)]" aria-hidden />
      <div className="relative mx-auto max-w-[1200px] px-5 py-32 text-center">
        <p className="mx-auto mb-6 inline-flex items-center gap-2 rounded-full border border-line bg-bg px-3 py-1 text-xs text-ink-2">
          <span className="rounded-full bg-ink px-2 py-0.5 text-[10px] font-semibold text-bg">Devnet</span> Try it with test tokens
        </p>
        <h2 className="mx-auto max-w-2xl font-display text-4xl font-semibold tracking-[-0.03em] md:text-6xl">Risk you can see.<br /><span className="text-ink-3">Protection you can buy.</span></h2>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link href="/app" className="pill-ink h-12 px-6 text-[15px]">Launch app <ArrowRight className="size-4" aria-hidden /></Link>
          <Link href="/docs" className="pill-line h-12 px-6 text-[15px]">Read the docs</Link>
        </div>
        {API_ENABLED && <Waitlist />}
      </div>
    </section>
  );
}
