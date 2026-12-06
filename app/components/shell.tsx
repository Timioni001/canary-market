"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import dynamic from "next/dynamic";
import type { ReactNode } from "react";
import { useLive, useMarket } from "@/lib/live";
import { clock } from "@/lib/math";
import { Chip, StateBadge } from "./ui";

const WalletButton = dynamic(() => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton), { ssr: false });

const NAV = [
  { href: "/", label: "Markets", icon: "M3 13h4v8H3zM10 8h4v13h-4zM17 3h4v18h-4z" },
  { href: "/trade", label: "Trade", icon: "M3 17l6-6 4 4 8-8M15 7h6v6" },
  { href: "/canaries", label: "Canaries", icon: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" },
  { href: "/protect", label: "Protect", icon: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" },
  { href: "/vault", label: "Vault", icon: "M4 7h16v13H4zM8 7V4h8v3M12 12v4" },
  { href: "/risk", label: "Risk Feed", icon: "M3 12h4l3-8 4 16 3-8h4" },
  { href: "/replay", label: "Replay Lab", icon: "M5 4v16l14-8z" },
];

export function Mark({ className = "" }: { className?: string }) {
  // A small bird in a square: the canary.
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <rect width="32" height="32" rx="9" fill="currentColor" />
      <path d="M9 19c0-4.4 3.1-8 7.5-8 2.3 0 4 1 5 2.4l2.5-.4-1.6 2.2c.3.6.4 1.2.4 1.9 0 4-3.4 6.9-7.6 6.9H9l2.2-2.4C9.8 21.2 9 20.2 9 19z" fill="var(--color-bg)" />
      <circle cx="19.5" cy="15" r="1.1" fill="currentColor" />
    </svg>
  );
}

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}

function LiveStrip() {
  const m = useMarket("SOL-PERP");
  const { playing, setPlaying } = useLive();
  if (!m) return <div className="h-5 w-40 animate-pulse rounded bg-surface-3" />;
  return (
    <div className="flex items-center gap-3">
      <StateBadge state={m.now.state} live />
      <span className="hidden font-mono text-xs text-ink-3 sm:inline">SOL-PERP · score {Math.round(m.now.score * 100)} · max {m.now.max_leverage.toFixed(1)}x · t {clock(m.now.t)}</span>
      <button onClick={() => setPlaying(!playing)} className="rounded-full border border-line px-2.5 py-1 font-mono text-[11px] text-ink-2 hover:border-line-2" aria-label={playing ? "Pause live feed" : "Resume live feed"}>
        {playing ? "Pause" : "Play"}
      </button>
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[232px_1fr]">
      <aside className="sticky top-0 hidden h-dvh flex-col border-r border-line bg-[#0c0c0e] px-4 py-5 lg:flex">
        <Link href="/" className="flex items-center gap-2.5 px-2">
          <Mark className="size-8 text-ink" />
          <div>
            <div className="font-display text-[17px] font-semibold leading-none tracking-tight">Canary</div>
            <div className="tag-plain mt-1 text-[10px]">Markets</div>
          </div>
        </Link>
        <nav className="mt-8 flex flex-col gap-0.5" aria-label="Primary">
          {NAV.map((n) => {
            const on = n.href === "/" ? path === "/" : path.startsWith(n.href);
            return (
              <Link key={n.href} href={n.href} aria-current={on ? "page" : undefined} className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors ${on ? "bg-surface-3 text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink"}`}>
                <Icon d={n.icon} />
                {n.label}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto space-y-3 px-2">
          <Chip tone="test">Devnet · simulated feed</Chip>
          <p className="text-xs leading-relaxed text-ink-3">Prices, canaries and limits are streamed from the protocol simulator until the programs are live on devnet.</p>
        </div>
      </aside>
      <div className="min-w-0">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-line bg-bg/85 px-4 backdrop-blur md:px-8">
          <Link href="/" className="flex items-center gap-2 lg:hidden">
            <Mark className="size-7 text-ink" />
          </Link>
          <LiveStrip />
          <WalletButton />
        </header>
        <nav className="flex gap-1 overflow-x-auto border-b border-line px-3 py-2 lg:hidden" aria-label="Primary mobile">
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} className={`shrink-0 rounded-full px-3 py-1.5 text-xs ${(n.href === "/" ? path === "/" : path.startsWith(n.href)) ? "bg-surface-3 text-ink" : "text-ink-2"}`}>
              {n.label}
            </Link>
          ))}
        </nav>
        <main className="mx-auto max-w-[1400px] px-4 py-8 md:px-8">{children}</main>
      </div>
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
