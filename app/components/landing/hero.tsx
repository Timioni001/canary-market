"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { animate, useReducedMotion } from "motion/react";
import { ArrowRight, Gauge, Scale, ShieldCheck } from "lucide-react";
import { useMarket } from "@/lib/live";
import { useChainLive, fp } from "@/lib/indexer";
import { Mark, SourceChip } from "@/components/shell";
import { ScoreRing, StateBadge, heat } from "@/components/ui";
import { HORIZONS, THRESHOLDS, horizonLabel, thresholdLabel } from "@/lib/replay";

export const ANCHORS = [
  ["Problem", "#problem"],
  ["How it works", "#how"],
  ["Protection", "#protect"],
  ["Architecture", "#architecture"],
  ["Proof", "#proof"],
  ["FAQ", "#faq"],
] as const;

export function LandingNav() {
  return (
    <header className="sticky top-0 z-30 border-b border-line/70 bg-bg/80 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between gap-4 px-5">
        <Link href="/" className="flex items-center gap-2.5" aria-label="Canary Markets home">
          <Mark className="size-8" />
          <span className="font-display text-[17px] font-semibold tracking-tight">Canary Markets</span>
        </Link>
        <nav className="hidden items-center gap-6 text-sm text-ink-2 lg:flex" aria-label="Sections">
          {ANCHORS.map(([label, href]) => (
            <a key={href} href={href} className="hover:text-ink">{label}</a>
          ))}
        </nav>
        <div className="flex items-center gap-3">
          <span className="hidden sm:inline-flex"><SourceChip /></span>
          <a href="#architecture" className="hidden text-sm text-ink-2 hover:text-ink md:inline">Docs</a>
          <Link href="/app" className="pill-canary">Launch app</Link>
        </div>
      </div>
    </header>
  );
}

/** A number that eases to its new value (instant when reduced motion is on). */
export function Num({ value, format }: { value: number; format: (v: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef(value);
  const reduce = useReducedMotion();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reduce) {
      el.textContent = format(value);
      last.current = value;
      return;
    }
    const c = animate(last.current, value, { duration: 0.6, ease: [0.2, 0.8, 0.2, 1], onUpdate: (v) => (el.textContent = format(v)) });
    last.current = value;
    return () => c.stop();
  }, [value, format, reduce]);
  return <span ref={ref} className="num">{format(value)}</span>;
}

const pctFmt = (v: number) => `${Math.round(v)}`;
const levFmt = (v: number) => `${v.toFixed(1)}x`;

/** Live SOL-PERP widget: risk gauge, state, max leverage and the canary surface. */
function HeroWidget() {
  const sim = useMarket("SOL-PERP");
  const { doc } = useChainLive();
  const chain = doc?.markets.find((m) => m.symbol === "SOL-PERP") ?? doc?.markets[0];
  if (!sim && !chain) return <div className="card h-[380px] animate-pulse" aria-label="Loading live market" />;

  const score = chain?.risk ? fp(chain.risk.ema) : sim!.now.ema;
  const state = chain?.risk ? chain.risk.state : sim!.now.state;
  const lev = chain?.risk ? fp(chain.risk.maxLeverage) : sim!.now.max_leverage;
  const surface = chain?.risk ? chain.risk.cells.flatMap((r) => r.map((c) => c?.priceYes ?? 0)) : sim!.now.surface;

  return (
    <div className="card relative overflow-hidden p-6" role="region" aria-label="SOL-PERP live feed risk">
      <div className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full bg-canary/10 blur-3xl" aria-hidden />
      <div className="flex items-center justify-between">
        <div>
          <div className="tag-plain">SOL-PERP</div>
          <div className="mt-1 text-sm text-ink-2">Chance the price feed breaks</div>
        </div>
        <StateBadge state={state} live />
      </div>
      <div className="mt-5 flex items-center gap-6">
        <ScoreRing score={score} state={state} size={136} />
        <div className="space-y-4">
          <div>
            <div className="tag-plain">Max leverage now</div>
            <div className="font-display text-4xl font-semibold"><Num value={lev} format={levFmt} /></div>
          </div>
          <div>
            <div className="tag-plain">Feed risk score</div>
            <div className="font-display text-2xl font-semibold"><Num value={score * 100} format={pctFmt} /><span className="text-base text-ink-3"> / 100</span></div>
          </div>
        </div>
      </div>
      <div className="mt-6 border-t border-line pt-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="tag-plain">Canary surface</div>
          <div className="font-mono text-[10px] text-ink-3">chance of drift beyond threshold</div>
        </div>
        <div className="grid grid-cols-[auto_repeat(3,1fr)] gap-1 text-xs" role="table" aria-label="Canary odds by threshold and window">
          <div role="row" className="contents">
            <div />
            {HORIZONS.map((h) => <div key={h} role="columnheader" className="text-center font-mono text-[10px] text-ink-3">{horizonLabel(h)}</div>)}
          </div>
          {THRESHOLDS.map((t, i) => (
            <div key={t} role="row" className="contents">
              <div role="rowheader" className="pr-2 font-mono text-[10px] leading-7 text-ink-3">&gt;{thresholdLabel(t)}</div>
              {HORIZONS.map((_, j) => {
                const p = surface[i * 3 + j] ?? 0;
                return <div key={j} role="cell" className="rounded-md py-1.5 text-center font-mono" style={{ background: heat(p) }}>{(p * 100).toFixed(0)}%</div>;
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function Hero() {
  return (
    <section className="relative">
      <div className="mx-auto grid max-w-[1200px] items-center gap-12 px-5 pb-12 pt-16 md:pt-24 lg:grid-cols-[1.1fr_0.9fr]">
        <div>
          <p className="tag mb-5 text-canary">Perps and prediction markets on Solana</p>
          <h1 className="font-display text-5xl font-semibold leading-[1.02] tracking-[-0.04em] md:text-7xl">See oracle failure before it happens.</h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-ink-2">
            Canary Markets pairs every perpetual market with prediction markets that price the risk of its own price feed failing. The exchange reads those odds in real time and adjusts leverage before traders and liquidity providers get hurt.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/app" className="pill-canary h-12 px-6 text-[15px]">Launch app <ArrowRight className="size-4" aria-hidden /></Link>
            <a href="#how" className="pill-line h-12 px-6 text-[15px]">How it works</a>
          </div>
        </div>
        <HeroWidget />
      </div>
      <div className="mx-auto grid max-w-[1200px] gap-px overflow-hidden border-y border-line bg-line px-0 sm:grid-cols-3">
        {[
          [Gauge, "Risk limits update every few seconds"],
          [Scale, "Settles on an independent reference price"],
          [ShieldCheck, "One tap protection for every position"],
        ].map(([Icon, text]) => {
          const I = Icon as typeof Gauge;
          return (
            <div key={text as string} className="flex items-center gap-3 bg-bg px-5 py-5 text-sm text-ink-2">
              <I className="size-5 shrink-0 text-canary" aria-hidden strokeWidth={1.8} />
              {text as string}
            </div>
          );
        })}
      </div>
    </section>
  );
}
