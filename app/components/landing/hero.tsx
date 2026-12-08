"use client";

import { Art } from "@/components/brand-art";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { Mark } from "@/components/shell-mark";
import { SourceChip } from "@/components/source-chip";
import { ThemeToggle } from "@/components/theme";
import { StateBadge } from "@/components/ui";
import { STATES } from "@/lib/replay";
import { chance, useAgo, useMarketRow, useMarketRows } from "./data";

export const ANCHORS = [
  ["How it works", "/#how"],
  ["Markets", "/#markets"],
  ["Shield", "/#shield"],
  ["Features", "/#features"],
  ["Builders", "/#builders"],
  ["FAQ", "/#faq"],
] as const;

/** Floating pill navigation. */
export function LandingNav() {
  return (
    <header className="sticky top-3 z-30 px-3">
      <div className="mx-auto flex h-14 max-w-[1100px] items-center justify-between gap-3 rounded-full border border-line bg-bg/80 pl-4 pr-2 shadow-[0_8px_30px_rgb(0_0_0/0.06)] backdrop-blur-md">
        <Link href="/" className="flex items-center gap-2" aria-label="Canary home">
          <Mark className="size-7" />
          <span className="font-display text-[16px] font-semibold tracking-tight">Canary</span>
        </Link>
        <nav className="hidden items-center gap-1 text-[13px] text-ink-2 lg:flex" aria-label="Sections">
          {ANCHORS.map(([label, href]) => (
            <a key={href} href={href} className="rounded-full px-3 py-1.5 transition-colors hover:bg-surface-3 hover:text-ink">{label}</a>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          <span className="hidden md:inline-flex"><SourceChip /></span>
          <ThemeToggle />
          <Link href="/app/trade" className="pill-ink">Launch app</Link>
        </div>
      </div>
    </header>
  );
}

/** A number that eases to its new value (instant when reduced motion is on). */
export function Num({ value, format }: { value: number; format: (v: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef(value);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const from = last.current;
    last.current = value;
    if (from === value || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.textContent = format(value);
      return;
    }
    // 600 ms ease-out cubic, close to the site's cubic-bezier(0.2, 0.8, 0.2, 1).
    const t0 = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / 600);
      el.textContent = format(from + (value - from) * (1 - (1 - k) ** 3));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, format]);
  return <span ref={ref} className="num">{format(value)}</span>;
}

const scoreFmt = (v: number) => `${Math.round(v)}`;
const levFmt = (v: number) => `${v.toFixed(1)}x`;
const MAX_LEV = 20;

/** Placeholder with the card's exact shape, so the hero never shows an empty state. */
function CardSkeleton() {
  const b = (c: string) => <div className={`${c} animate-pulse rounded bg-surface-3 motion-reduce:animate-none`} />;
  return (
    <div className="card min-h-[356px] p-6 md:min-h-[364px] md:p-7" role="status" aria-label="Loading Instinct for SOL-PERP">
      <div className="flex items-center justify-between">{b("h-4 w-24")}{b("h-6 w-24 rounded-full")}</div>
      <div className="mt-8">{b("h-3 w-24")}<div className="mt-3">{b("h-16 w-28")}</div></div>
      <div className="mt-8">{b("h-3 w-full")}<div className="mt-3">{b("h-2 w-full rounded-full")}</div></div>
      <div className="mt-7">{b("h-9 w-64 rounded-full")}</div>
    </div>
  );
}

/**
 * The signature element: Instinct for SOL-PERP, live. The score and leverage ease
 * to each new value and the leverage bar slides when the score moves. Nothing
 * else on the page moves on its own.
 */
function CanaryCard() {
  const m = useMarketRow("SOL-PERP");
  if (!m) return <CardSkeleton />;
  const s = Math.max(0, Math.min(3, m.state | 0));
  return (
    <div className="card relative min-h-[356px] text-ink overflow-hidden p-6 md:min-h-[364px] md:p-7" role="region" aria-label="Instinct for SOL-PERP, live">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-baseline gap-2">
          <span className="font-display text-lg font-semibold tracking-tight">Instinct</span>
          <span className="font-mono text-xs text-ink-3">· SOL-PERP</span>
        </div>
        <StateBadge state={s} live />
      </div>

      <div className="mt-7 flex items-end justify-between gap-4">
        <div>
          <div className="tag-plain">Canary Score</div>
          <div className="mt-1 font-display text-7xl font-semibold leading-none tracking-[-0.04em]"><Num value={m.score} format={scoreFmt} /></div>
        </div>
        <p className="pb-1 text-right font-mono text-xs leading-relaxed text-ink-3">0 is calm<br />80 halts new risk</p>
      </div>

      <div className="mt-7">
        <div className="flex items-baseline justify-between">
          <span className="tag-plain">Max leverage now</span>
          <span className="font-display text-2xl font-semibold"><Num value={m.maxLeverage} format={levFmt} /></span>
        </div>
        <div className="mt-2.5 h-2 overflow-hidden rounded-full bg-surface-3" role="meter" aria-label="Max leverage" aria-valuemin={0} aria-valuemax={MAX_LEV} aria-valuenow={Number(m.maxLeverage.toFixed(1))}>
          <div className="h-full origin-left rounded-full bg-ink transition-transform duration-700 ease-[var(--ease-snap)] motion-reduce:transition-none" style={{ transform: `scaleX(${Math.max(0.02, Math.min(1, m.maxLeverage / MAX_LEV))})` }} />
        </div>
        <div className="mt-1.5 flex justify-between font-mono text-[10px] text-ink-3"><span>1x</span><span>{MAX_LEV}x</span></div>
      </div>

      <p className="mt-6 inline-flex items-center gap-2 rounded-full border border-line-2 bg-surface-2 py-1.5 pl-1.5 pr-3.5 text-sm">
        <span className="rounded-full bg-ink px-2 py-0.5 font-mono text-xs font-semibold text-bg num">{chance(m.odds)}</span>
        <span className="text-ink-2">SOL feed signal: chance of a bad price this hour</span>
      </p>
      <span className="sr-only">State {STATES[s]}.</span>
    </div>
  );
}

const KEEPER_URL = process.env.NEXT_PUBLIC_KEEPER_URL || "";

/** One quiet line of live facts: markets watched, risk updates today, last update. */
function StatsLine() {
  const { rows, source, at } = useMarketRows();
  const ago = useAgo(at);
  const health = useQuery({
    queryKey: ["landing", "keeper"],
    enabled: source === "chain" && !!KEEPER_URL,
    refetchInterval: 30_000,
    queryFn: async () => (await fetch(`${KEEPER_URL}/health`, { cache: "no-store" })).json() as Promise<{ today?: { counts: Record<string, number> } }>,
  });
  const today = health.data?.today?.counts.risk;
  const parts = [
    rows.length ? `${rows.length} markets watched` : null,
    source === "chain" ? (today !== undefined ? `${today.toLocaleString("en-US")} risk updates today` : null) : "simulated risk updates",
    ago !== null ? `last update ${ago}s ago` : null,
  ];
  return (
    <p className="mt-7 min-h-8 font-mono text-xs leading-4 text-ink-3 sm:min-h-4" aria-live="off">
      {rows.length ? parts.filter(Boolean).join(" · ") : <span className="inline-block h-4 w-72 max-w-full animate-pulse rounded bg-surface-3 align-middle motion-reduce:animate-none" aria-hidden />}
    </p>
  );
}

export function Hero() {
  return (
    <section className="relative">
      <div className="mx-auto grid max-w-[1200px] items-center gap-12 px-5 pb-16 pt-16 md:pt-24 lg:grid-cols-[1.1fr_0.9fr] lg:pb-24">
        <div>
          <h1 className="font-display text-5xl font-semibold leading-[1.02] tracking-[-0.04em] md:text-7xl">Every market has a canary.</h1>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-ink-2">
            Canary is a perp exchange with instincts. It senses bad prices early and protects your trade by reflex.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-6">
            <Link href="/app/trade" className="pill-ink h-12 px-6 text-[15px]">Launch app <ArrowRight className="size-4" aria-hidden /></Link>
            <a href="#how" className="link-underline text-[15px] font-medium text-ink-2 hover:text-ink">How it works</a>
          </div>
          <StatsLine />
        </div>
        <Art kind="dawn" mark={false} className="rounded-[34px] p-2.5 pb-10 md:p-3.5 md:pb-14">
          <CanaryCard />
        </Art>
      </div>
    </section>
  );
}
