"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import dynamic from "next/dynamic";
import type { ReactNode } from "react";
import { LayoutGrid, CandlestickChart, Bird, ShieldCheck, Landmark, Activity, History, type LucideIcon } from "lucide-react";
import { useLive, useMarket } from "@/lib/live";
import { useChainLive } from "@/lib/indexer";
import { Chip, StateBadge } from "./ui";

const WalletButton = dynamic(() => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton), { ssr: false });

export const NAV: { href: string; label: string; short: string; icon: LucideIcon }[] = [
  { href: "/app", label: "Markets", short: "Markets", icon: LayoutGrid },
  { href: "/app/trade", label: "Trade", short: "Trade", icon: CandlestickChart },
  { href: "/app/canaries", label: "Canaries", short: "Canaries", icon: Bird },
  { href: "/app/protect", label: "Protect", short: "Protect", icon: ShieldCheck },
  { href: "/app/vault", label: "Vault", short: "Vault", icon: Landmark },
  { href: "/app/risk", label: "Risk Feed", short: "Risk", icon: Activity },
  { href: "/app/replay", label: "Replay Lab", short: "Replay", icon: History },
];

const isOn = (path: string, href: string) => (href === "/app" ? path === "/app" || path === "/app/" : path.startsWith(href));

export function Mark({ className = "" }: { className?: string }) {
  // A small bird in a rounded square: the canary.
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <rect width="32" height="32" rx="9" fill="var(--color-canary)" />
      <path d="M9 19c0-4.4 3.1-8 7.5-8 2.3 0 4 1 5 2.4l2.5-.4-1.6 2.2c.3.6.4 1.2.4 1.9 0 4-3.4 6.9-7.6 6.9H9l2.2-2.4C9.8 21.2 9 20.2 9 19z" fill="#16130a" />
      <circle cx="19.5" cy="15" r="1.1" fill="var(--color-canary)" />
    </svg>
  );
}

export function SourceChip() {
  const { source } = useChainLive();
  return source === "chain" ? <Chip tone="info" live>Devnet · live</Chip> : <Chip tone="test">Devnet · simulation</Chip>;
}

function RiskTicker() {
  const m = useMarket("SOL-PERP");
  const { playing, setPlaying } = useLive();
  if (!m) return <div className="h-6 w-48 animate-pulse rounded-full bg-surface-3" aria-label="Loading risk ticker" />;
  return (
    <div className="flex min-w-0 items-center gap-3" aria-live="polite">
      <StateBadge state={m.now.state} live />
      <span className="hidden truncate font-mono text-xs text-ink-2 sm:inline">
        SOL-PERP · feed risk {Math.round(m.now.ema * 100)} · max {m.now.max_leverage.toFixed(1)}x
      </span>
      <button onClick={() => setPlaying(!playing)} className="hidden rounded-full border border-line px-2.5 py-1 font-mono text-[11px] text-ink-2 hover:border-line-2 md:inline" aria-label={playing ? "Pause live feed" : "Resume live feed"}>
        {playing ? "Pause" : "Play"}
      </button>
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[232px_1fr]">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-bg">Skip to content</a>
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-line bg-[#0c0c0e] px-4 py-5 lg:flex">
        <Link href="/" className="flex items-center gap-2.5 px-2" aria-label="Canary Markets home">
          <Mark className="size-8" />
          <div>
            <div className="font-display text-[17px] font-semibold leading-none tracking-tight">Canary</div>
            <div className="tag-plain mt-1 text-[10px]">Markets</div>
          </div>
        </Link>
        <nav className="mt-8 flex flex-col gap-0.5" aria-label="Primary">
          {NAV.map((n) => {
            const on = isOn(path, n.href);
            const Icon = n.icon;
            return (
              <Link key={n.href} href={n.href} aria-current={on ? "page" : undefined} className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors ${on ? "bg-surface-3 text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink"}`}>
                <Icon className={`size-[18px] ${on ? "text-canary" : ""}`} aria-hidden strokeWidth={1.8} />
                {n.label}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto space-y-3 px-2">
          <SourceChip />
          <p className="text-xs leading-relaxed text-ink-3">Devnet only. No real funds. Until the indexer is connected, screens stream the protocol simulator and say so.</p>
          <p className="mt-2 text-xs text-ink-3">Charts by <a href="https://www.tradingview.com/" className="underline hover:text-ink" target="_blank" rel="noreferrer">TradingView</a>.</p>
        </div>
      </aside>
      <div className="min-w-0 pb-20 lg:pb-0">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-line bg-bg/85 px-4 backdrop-blur md:px-8">
          <Link href="/" className="flex items-center gap-2 lg:hidden" aria-label="Canary Markets home">
            <Mark className="size-7" />
          </Link>
          <RiskTicker />
          <div className="flex items-center gap-3">
            <span className="hidden md:inline-flex lg:hidden"><SourceChip /></span>
            <WalletButton />
          </div>
        </header>
        <main id="main" className="mx-auto max-w-[1400px] px-4 py-8 md:px-8">{children}</main>
      </div>
      {/* Mobile: bottom navigation, reachable one-handed. */}
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-7 border-t border-line bg-bg/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden" aria-label="Primary mobile">
        {NAV.map((n) => {
          const on = isOn(path, n.href);
          const Icon = n.icon;
          return (
            <Link key={n.href} href={n.href} aria-current={on ? "page" : undefined} className={`flex flex-col items-center gap-1 py-2.5 text-[10px] ${on ? "text-ink" : "text-ink-3"}`}>
              <Icon className={`size-5 ${on ? "text-canary" : ""}`} aria-hidden strokeWidth={1.8} />
              {n.short}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

export function PageHead({ tag, title, children, right }: { tag: string; title: string; children?: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-6 animate-rise">
      <div className="max-w-2xl">
        <p className="tag mb-3">{tag}</p>
        <h1 className="font-display text-4xl font-semibold tracking-[-0.035em] md:text-5xl">{title}</h1>
        {children && <p className="mt-3 text-[15px] leading-relaxed text-ink-2">{children}</p>}
      </div>
      {right}
    </div>
  );
}
