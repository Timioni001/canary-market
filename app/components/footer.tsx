// Site footer: monochrome, three link columns, a large wordmark across the
// bottom. Columns fade and rise in on scroll with a light stagger and the
// wordmark reveals as the footer enters view; with reduced motion everything
// renders in place. Transforms and opacity only, so nothing shifts layout.
// Server component: the reveal is CSS plus one small observer.

import Link from "next/link";
import type { CSSProperties } from "react";
import { Reveal } from "@/components/reveal";
import { Mark } from "@/components/shell-mark";
import { REPO } from "@/lib/site";

const COLUMNS: { title: string; links: { label: string; href: string; external?: boolean }[] }[] = [
  {
    title: "Product",
    links: [
      { label: "Markets", href: "/app" },
      { label: "Trade", href: "/app/trade" },
      { label: "Canaries", href: "/app/canaries" },
      { label: "Protect", href: "/app/protect" },
      { label: "Vault", href: "/app/vault" },
    ],
  },
  {
    title: "Resources",
    links: [
      { label: "Docs", href: "/docs" },
      { label: "Litepaper", href: "/litepaper" },
      { label: "Metrics", href: "/app/metrics" },
      { label: "Status", href: "/app/status" },
      { label: "Security", href: "/docs/security" },
      { label: "GitHub", href: REPO, external: true },
    ],
  },
  {
    title: "Legal",
    links: [
      { label: "Risk disclosure", href: "/legal/risk" },
      { label: "Terms", href: "/legal/terms" },
    ],
  },
];

export function Footer() {
  const step = (i: number) => ({ "--i": i }) as CSSProperties;
  return (
    <footer className="relative overflow-hidden border-t border-line bg-bg text-ink">
      <Reveal className="mx-auto max-w-[1200px] px-5 pt-16">
        <div className="grid gap-10 md:grid-cols-[1.4fr_repeat(3,1fr)]">
          <div className="reveal-item" style={step(0)}>
            <Link href="/" className="inline-flex items-center gap-2" aria-label="Canary Markets home">
              <Mark className="size-7" />
              <span className="font-display text-[17px] font-semibold tracking-tight">Canary Markets</span>
            </Link>
            <p className="mt-4 max-w-xs text-sm leading-relaxed text-ink-2">Perpetuals that price the risk of their own price feed failing.</p>
            <div className="mt-6 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-2 rounded-full border border-line px-3 py-1.5 text-xs text-ink-2">
                <span className="relative flex size-2" aria-hidden>
                  <span className="absolute inline-flex size-full rounded-full bg-ink opacity-60 motion-safe:animate-ping" />
                  <span className="relative inline-flex size-2 rounded-full bg-ink" />
                </span>
                Live on Solana devnet
              </span>
              <span className="rounded-full border border-line px-3 py-1.5 text-xs text-ink-2">Built on Solana</span>
            </div>
          </div>
          {COLUMNS.map((c, i) => (
            <nav key={c.title} className="reveal-item" style={step(i + 1)} aria-label={c.title}>
              <h2 className="text-xs font-medium uppercase tracking-[0.08em] text-ink-3">{c.title}</h2>
              <ul className="mt-4 space-y-2.5">
                {c.links.map((l) => (
                  <li key={l.label}>
                    {l.external ? (
                      <a href={l.href} target="_blank" rel="noreferrer" className="link-underline text-sm text-ink-2 hover:text-ink">{l.label}</a>
                    ) : (
                      <Link href={l.href} className="link-underline text-sm text-ink-2 hover:text-ink">{l.label}</Link>
                    )}
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
        <div style={step(4)} className="reveal-item mt-14 flex flex-col gap-3 border-t border-line pt-6 text-xs leading-relaxed text-ink-3 md:flex-row md:items-start md:justify-between">
          <p className="max-w-2xl">Perpetuals and prediction markets carry risk of loss. Nothing here is financial advice. Devnet only, test tokens only, no real funds.</p>
          <p className="shrink-0">Charts by <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer" className="link-underline hover:text-ink">TradingView</a></p>
        </div>
      </Reveal>
      {/* The wordmark sits in a fixed-height box so its reveal never moves the page. */}
      <Reveal amount={0.3} className="relative mt-6 h-[clamp(96px,22vw,300px)] select-none overflow-hidden">
        <div aria-hidden
          className="reveal-word absolute inset-x-0 top-0 text-center font-display text-[clamp(120px,27vw,380px)] font-semibold leading-[0.8] tracking-[-0.06em] text-ink">
          canary
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-bg to-transparent" aria-hidden />
      </Reveal>
    </footer>
  );
}
