// Landing sections with no client state: rendered at build time and shipped
// as HTML, so they add no JavaScript and no hydration work.

import Link from "next/link";
import type React from "react";
import { ArrowRight, ArrowUpRight, Bird, ChevronDown, Gauge, ShieldCheck } from "lucide-react";
import { heat } from "@/components/ui";
import { REPO } from "@/lib/site";
import { Art, type ArtKind } from "@/components/brand-art";
import { Mark } from "@/components/shell-mark";

const ART: ArtKind[] = ["dawn", "halftone", "ascii"];

const STEPS = [
  { icon: Bird, title: "Instinct senses.", text: "Signals from across the market watch every price feed and price the chance it drifts from the real price." },
  { icon: Gauge, title: "Canary Score rises when trouble builds.", text: "Signal odds, depth and feed health fold into one number from 0 to 100." },
  { icon: ShieldCheck, title: "Reflexes tighten limits and Canary Shield covers you.", text: "Max leverage steps down on its own. One tap buys cover that pays if the feed breaks." },
];

export function HowItWorks() {
  return (
    <section id="how" className="scroll-mt-20 border-t border-line" aria-labelledby="how-h">
      <div className="mx-auto max-w-[1200px] px-5 py-20 md:py-24">
        <h2 id="how-h" className="font-display text-3xl font-semibold tracking-[-0.03em] md:text-5xl">How it works</h2>
        <ol className="mt-12 grid gap-10 md:grid-cols-3 md:gap-8">
          {STEPS.map((s, i) => {
            const Icon = s.icon;
            return (
              <li key={s.title}>
                <Art kind={ART[i]} mark={false} className="mb-6 grid h-40 place-items-center rounded-2xl">
                  <Icon className="size-11 text-white drop-shadow-[0_2px_12px_rgb(0_0_0/0.5)]" strokeWidth={1.4} aria-hidden />
                </Art>
                <div className="flex items-center gap-3">
                  <Icon className="size-6" strokeWidth={1.5} aria-hidden />
                  <span className="font-mono text-xs text-ink-3">0{i + 1}</span>
                </div>
                <h3 className="mt-5 font-display text-xl font-semibold leading-snug tracking-tight">{s.title}</h3>
                <p className="mt-2 text-[15px] leading-relaxed text-ink-2">{s.text}</p>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

// ---- Features bento: one line, one small visual and a docs link per tile.

const GRID = [0.03, 0.06, 0.12, 0.04, 0.1, 0.24, 0.02, 0.05, 0.11];

function ScoreVisual() {
  return (
    <div className="flex items-end gap-5" aria-hidden>
      <div className="grid grid-cols-3 gap-1">
        {GRID.map((p, i) => <span key={i} className="grid size-9 place-items-center rounded-md font-mono text-[10px]" style={{ background: heat(p * 2) }}>{Math.round(p * 100)}%</span>)}
      </div>
      <div className="pb-1">
        <div className="font-display text-5xl font-semibold leading-none tracking-[-0.04em]">12</div>
        <div className="tag-plain mt-1">score</div>
      </div>
    </div>
  );
}

function ShieldVisual() {
  return (
    <div className="flex items-center justify-between rounded-xl border border-line bg-surface-2 px-4 py-3 font-mono text-xs" aria-hidden>
      <span className="flex items-center gap-2 text-ink-2"><ShieldCheck className="size-4 text-ink" strokeWidth={1.6} /> Feed broke 5%</span>
      <span className="text-ink">+$16,000</span>
    </div>
  );
}

function ReceiptVisual() {
  return (
    <dl className="grid grid-cols-2 gap-2 font-mono text-xs" aria-hidden>
      <div className="rounded-lg border border-line px-3 py-2"><dt className="text-ink-3">Trading feed</dt><dd className="mt-0.5 text-ink">$139.40</dd></div>
      <div className="rounded-lg border border-line px-3 py-2"><dt className="text-ink-3">Reference</dt><dd className="mt-0.5 text-ink">$150.02</dd></div>
      <div className="col-span-2 rounded-lg bg-surface-3 px-3 py-2 text-ink">Healthy at the reference. Not liquidated.</div>
    </dl>
  );
}

function DesertVisual() {
  return (
    <div className="font-mono text-xs" aria-hidden>
      <div className="flex justify-between text-ink-3"><span>Keepers silent for a day</span><span>216,000 slots</span></div>
      <div className="mt-2 h-1.5 rounded-full bg-surface-3"><div className="h-full w-full rounded-full bg-ink" /></div>
      <div className="mt-3 inline-flex rounded-full border border-line-2 px-3 py-1 text-ink">Exit at the last fair price</div>
    </div>
  );
}

function ProofVisual() {
  return (
    <div className="flex flex-wrap gap-2 font-mono text-xs" aria-hidden>
      {["Groth16", "388 bytes", "verified on-chain"].map((t) => <span key={t} className="rounded-full border border-line-2 px-3 py-1">{t}</span>)}
    </div>
  );
}

function ModeVisual() {
  return (
    <div className="inline-flex rounded-full border border-line bg-surface-2 p-1 text-xs" aria-hidden>
      <span className="rounded-full bg-ink px-3 py-1 font-medium text-bg">Simple</span>
      <span className="px-3 py-1 text-ink-2">Pro</span>
    </div>
  );
}

const FEATURES: { title: string; line: string; href: string; visual: React.ReactNode; wide?: boolean; full?: boolean }[] = [
  { title: "Instinct", line: "Signals on every price feed fold into one Canary Score.", href: "/docs/risk-engine", visual: <ScoreVisual />, wide: true },
  { title: "Canary Shield", line: "Cover that pays when the feed breaks.", href: "/docs/protection", visual: <ShieldVisual /> },
  { title: "Fair Liquidation Receipts", line: "Every liquidation shows both prices.", href: "/docs/clearing#liquidation-receipts", visual: <ReceiptVisual /> },
  { title: "Desert Mode", line: "If keepers stop, you can still exit.", href: "/docs/clearing#desert-mode", visual: <DesertVisual /> },
  { title: "Proof of Risk", line: "A zero-knowledge proof that the score follows the formula.", href: "/docs/proof-of-risk", visual: <ProofVisual /> },
  { title: "Simple and Pro", line: "One tap to trade. Full depth when you want it.", href: "/docs/getting-started", visual: <ModeVisual />, full: true },
];

export function Features() {
  return (
    <section id="features" className="scroll-mt-20 border-t border-line" aria-labelledby="features-h">
      <div className="mx-auto max-w-[1200px] px-5 py-20 md:py-24">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2 id="features-h" className="font-display text-3xl font-semibold tracking-[-0.03em] md:text-5xl">Built for bad days</h2>
          <Link href="/protocol" className="inline-flex items-center gap-1 text-sm text-ink-2 hover:text-ink">Replays, architecture and live proof <ArrowRight className="size-4" aria-hidden /></Link>
        </div>
        <ul className="mt-10 grid gap-3 md:grid-cols-3">
          {FEATURES.map((f) => (
            <li key={f.title} className={`card flex flex-col justify-between gap-8 p-6 ${f.wide ? "md:col-span-2" : ""} ${f.full ? "md:col-span-3 md:flex-row md:items-center" : ""}`}>
              <div>
                <h3 className="font-display text-lg font-semibold tracking-tight">{f.title}</h3>
                <p className="mt-1 text-[15px] text-ink-2">{f.line}</p>
              </div>
              <div>{f.visual}</div>
              <Link href={f.href} className="inline-flex items-center gap-1 self-start text-sm text-ink-2 hover:text-ink">Read the docs <ArrowUpRight className="size-3.5" aria-hidden /><span className="sr-only"> on {f.title}</span></Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

// ---- For builders

const SNIPPET = [
  ["let", " oracle = canary_risk_oracle::read(acc.owner.as_ref(), &data)?;"],
  ["if", " oracle.is_stale(clock.slot, 150) { return Err(Stale.into()); }"],
  ["let", " score = oracle.ema_bps;            // Canary Score, 0 to 10,000"],
  ["let", " odds = oracle.odds(500, 3_600);    // 5% drift within an hour"],
  ["let", " ltv = canary_risk_oracle::example_ltv_bps(oracle, 8_000);"],
];

export function Builders() {
  return (
    <section id="builders" className="scroll-mt-20 border-t border-line" aria-labelledby="builders-h">
      <div className="mx-auto grid max-w-[1200px] items-center gap-10 px-5 py-20 md:py-24 lg:grid-cols-[0.8fr_1.2fr]">
        <div>
          <h2 id="builders-h" className="font-display text-3xl font-semibold tracking-[-0.03em] md:text-5xl">Read Canary's Instinct from any Solana program.</h2>
          <p className="mt-4 max-w-md text-[15px] leading-relaxed text-ink-2">A lender can cut its loan to value when a feed looks weak. One account per market, no fees, no permission.</p>
          <div className="mt-6 flex flex-wrap gap-x-6 gap-y-3 text-sm">
            <Link href="/docs/api#the-risk-oracle-account" className="inline-flex items-center gap-1 text-ink-2 underline hover:text-ink">Risk oracle docs</Link>
            <a href={`${REPO}/tree/main/examples/canary-lender`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-ink-2 underline hover:text-ink">Example lender <ArrowUpRight className="size-3.5" aria-hidden /></a>
          </div>
        </div>
        <figure className="card overflow-hidden">
          <figcaption className="flex items-center justify-between border-b border-line px-5 py-3 font-mono text-xs text-ink-3"><span>lib.rs</span><span>Rust · no_std</span></figcaption>
          <pre className="overflow-x-auto px-5 py-5 font-mono text-[13px] leading-7"><code>{SNIPPET.map(([k, rest], i) => <span key={i} className="block"><span className="text-ink-3">{k}</span>{rest}</span>)}</code></pre>
        </figure>
      </div>
    </section>
  );
}

// ---- FAQ: objections first. Native details, so it needs no JavaScript.

const FAQ: [string, string][] = [
  ["What is Instinct?", "Instinct is the part of Canary that senses bad prices before they land. Signals on every price feed price the chance of a drift and fold into the Canary Score, which sets your limits by reflex."],
  ["Can someone push the odds just to cut leverage?", "It costs them money. Pushing the odds means buying YES at rising prices, and every Signal settles on an independent reference price, so a false scare loses its stake. Limits also move at a capped rate and a new state needs confirmed updates."],
  ["What happens if the price feed fails?", "A position is liquidated only if it is underwater at both the trading feed and the independent reference. A stale feed turns the market reduce-only. If keepers stop, Desert Mode lets everyone exit at the last fair price."],
  ["Is it live?", "Yes, on Solana devnet with test tokens. Seven programs run there today. No real funds yet."],
  ["Why Solana?", "Risk limits that update every few seconds and Signals that reprice all day need fast blocks and fees under a cent. Solana also lets any program read the score in the same transaction."],
];

export function Faq() {
  return (
    <section id="faq" className="scroll-mt-20 border-t border-line" aria-labelledby="faq-h">
      <div className="mx-auto grid max-w-[1200px] gap-10 px-5 py-20 md:py-24 lg:grid-cols-[0.8fr_1.2fr]">
        <h2 id="faq-h" className="font-display text-3xl font-semibold tracking-[-0.03em] md:text-5xl">Questions</h2>
        <div className="divide-y divide-line border-y border-line">
          {FAQ.map(([q, a]) => (
            <details key={q} className="group">
              <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 py-4 text-left text-base font-medium [&::-webkit-details-marker]:hidden">
                {q}
                <ChevronDown className="size-4 shrink-0 text-ink-3 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
              </summary>
              <p className="pb-5 pr-8 text-[15px] leading-relaxed text-ink-2">{a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

export function FinalCta() {
  return (
    <section className="border-t border-line">
      <div className="mx-auto max-w-[1200px] px-5 py-16 md:py-20">
        <Art kind="dawn" mark={false} className="rounded-[32px] px-6 pb-36 pt-20 text-center md:pb-44 md:pt-24">
          <Mark className="mx-auto size-12 text-white" />
          <h2 className="mx-auto mt-8 max-w-2xl font-display text-4xl font-semibold tracking-[-0.03em] text-white md:text-6xl">Trade with Instinct on your side.</h2>
          <div className="mt-8 flex justify-center">
            <Link href="/app/trade" className="inline-flex h-12 items-center gap-2 rounded-full bg-white px-6 text-[15px] font-semibold text-black transition-colors hover:bg-white/90">Launch app <ArrowRight className="size-4" aria-hidden /></Link>
          </div>
        </Art>
      </div>
    </section>
  );
}
