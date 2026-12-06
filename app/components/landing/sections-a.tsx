"use client";

import Link from "next/link";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { useLive } from "@/lib/live";
import { useChainLive, fp } from "@/lib/indexer";
import { StateBadge } from "@/components/ui";
import { money } from "@/lib/math";
import { PROBLEM_STATS, SOURCES } from "@/lib/site";
import { Marquee } from "@/components/ui-kit/marquee";

export function Section({ id, eyebrow, title, children, intro }: { id?: string; eyebrow: string; title: string; intro?: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 border-t border-line">
      <div className="mx-auto max-w-[1200px] px-5 py-20 md:py-24">
        <p className="tag mb-4">{eyebrow}</p>
        <h2 className="max-w-3xl font-display text-3xl font-semibold tracking-[-0.03em] md:text-5xl">
          {title.split("|")[0]}
          {title.includes("|") && <span className="text-ink-3">{title.split("|")[1]}</span>}
        </h2>
        {intro && <p className="mt-4 max-w-2xl text-[17px] leading-relaxed text-ink-2">{intro}</p>}
        <div className="mt-12">{children}</div>
      </div>
    </section>
  );
}

const price = (v: number) => (v >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 0 }) : v >= 10 ? v.toFixed(2) : v.toFixed(4));

/** Market, mark, 1h feed risk, state, max leverage, OI used, canary volume. */
export function MarketsTable() {
  const { markets, idx } = useLive();
  const { doc } = useChainLive();
  const rows = doc
    ? doc.markets.map((m) => {
        const cells = m.risk?.cells ?? [];
        const oneHour = cells[1]?.[1]?.priceYes ?? 0; // 5% drift within 1 hour
        const oi = fp(m.oiLong) * fp(m.mark);
        return { symbol: m.symbol, mark: fp(m.mark), risk1h: oneHour, state: m.risk?.state ?? 0, lev: fp(m.risk?.maxLeverage), oiUsed: m.risk ? oi / Math.max(1, fp(m.risk.oiCap)) : 0, vol: cells.flat().reduce((a, c) => a + Number(c?.volume ?? 0) / 1e6, 0) };
      })
    : markets.map((m) => {
        const s = m.replay.on.samples;
        const now = s[Math.min(idx, s.length - 1)];
        return {
          symbol: m.symbol, mark: now.trading * m.scale, risk1h: now.surface[4], state: now.state, lev: now.max_leverage,
          // The simulator models odds and depth, not trade volume.
          oiUsed: now.open_interest / Math.max(1, now.oi_cap), vol: null as number | null,
        };
      });
  return (
    <section className="mx-auto max-w-[1200px] px-5 py-14" aria-labelledby="markets-h">
      <div className="mb-5 flex items-end justify-between gap-4">
        <h2 id="markets-h" className="font-display text-2xl font-semibold tracking-tight">Live markets</h2>
        <Link href="/app" className="inline-flex items-center gap-1 text-sm text-ink-2 hover:text-ink">View all markets <ArrowRight className="size-4" aria-hidden /></Link>
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
          <caption className="sr-only">Perpetual markets with their live feed risk and limits</caption>
          <thead>
            <tr className="border-b border-line text-left">
              {["Market", "Mark price", "1h feed risk (5% drift)", "Risk state", "Max leverage", "OI used", "Canary volume 24h"].map((h, i) => (
                <th key={h} scope="col" className={`px-5 py-3 font-mono text-[11px] font-normal uppercase tracking-[0.08em] text-ink-3 ${i > 0 && i !== 3 ? "text-right" : ""}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && Array.from({ length: 4 }, (_, i) => (
              <tr key={i} className="border-b border-line last:border-0"><td colSpan={7} className="px-5 py-4"><div className="h-5 animate-pulse rounded bg-surface-3" /></td></tr>
            ))}
            {rows.map((r) => (
              <tr key={r.symbol} className="border-b border-line last:border-0 hover:bg-surface-2">
                <th scope="row" className="px-5 py-4 text-left font-display font-semibold">
                  <Link href={`/app/trade?m=${r.symbol}`} className="hover:text-ink">{r.symbol}</Link>
                </th>
                <td className="px-5 py-4 text-right font-mono">${price(r.mark)}</td>
                <td className="px-5 py-4 text-right font-mono">{(r.risk1h * 100).toFixed(1)}% chance</td>
                <td className="px-5 py-4"><StateBadge state={r.state} /></td>
                <td className="px-5 py-4 text-right font-mono">{r.lev.toFixed(1)}x</td>
                <td className="px-5 py-4 text-right font-mono">{(Math.min(1, r.oiUsed) * 100).toFixed(0)}%</td>
                <td className="px-5 py-4 text-right font-mono">{r.vol === null ? <span className="text-ink-3" title="Not modeled in simulation">n/a</span> : money(r.vol, 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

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
