"use client";

// Site footer: monochrome, three link columns, a large wordmark across the
// bottom. Columns fade and rise in on scroll with a light stagger and the
// wordmark reveals as the footer enters view; with reduced motion everything
// renders in place. Transforms and opacity only, so nothing shifts layout.

import Link from "next/link";
import { motion, useReducedMotion, type Variants } from "motion/react";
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
  const reduce = useReducedMotion();
  const col: Variants = reduce
    ? { hidden: { opacity: 1, y: 0 }, show: { opacity: 1, y: 0 } }
    : { hidden: { opacity: 0, y: 14 }, show: (i: number) => ({ opacity: 1, y: 0, transition: { duration: 0.5, delay: i * 0.07, ease: [0.2, 0.8, 0.2, 1] } }) };
  const word: Variants = reduce
    ? { hidden: { opacity: 1, y: 0 }, show: { opacity: 1, y: 0 } }
    : { hidden: { opacity: 0, y: "18%" }, show: { opacity: 1, y: 0, transition: { duration: 1, ease: [0.2, 0.8, 0.2, 1] } } };

  return (
    <footer className="relative overflow-hidden border-t border-line bg-bg text-ink">
      <motion.div initial="hidden" whileInView="show" viewport={{ once: true, amount: 0.2 }} className="mx-auto max-w-[1200px] px-5 pt-16">
        <div className="grid gap-10 md:grid-cols-[1.4fr_repeat(3,1fr)]">
          <motion.div variants={col} custom={0}>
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
          </motion.div>
          {COLUMNS.map((c, i) => (
            <motion.nav key={c.title} variants={col} custom={i + 1} aria-label={c.title}>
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
            </motion.nav>
          ))}
        </div>
        <motion.div variants={col} custom={4} className="mt-14 flex flex-col gap-3 border-t border-line pt-6 text-xs leading-relaxed text-ink-3 md:flex-row md:items-start md:justify-between">
          <p className="max-w-2xl">Perpetuals and prediction markets carry risk of loss. Nothing here is financial advice. Devnet only, test tokens only, no real funds.</p>
          <p className="shrink-0">Charts by <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer" className="link-underline hover:text-ink">TradingView</a></p>
        </motion.div>
      </motion.div>
      {/* The wordmark sits in a fixed-height box so its reveal never moves the page. */}
      <div className="relative mt-6 h-[clamp(96px,22vw,300px)] select-none overflow-hidden" aria-hidden>
        <motion.div initial="hidden" whileInView="show" viewport={{ once: true, amount: 0.3 }} variants={word}
          className="absolute inset-x-0 top-0 text-center font-display text-[clamp(120px,27vw,380px)] font-semibold leading-[0.8] tracking-[-0.06em] text-ink">
          canary
        </motion.div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-bg to-transparent" />
      </div>
    </footer>
  );
}
