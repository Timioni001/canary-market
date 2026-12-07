"use client";

import { WalletButton } from "@/components/wallet";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { LayoutGrid, CandlestickChart, Bird, ShieldCheck, Landmark, Activity, History, Wallet, Ellipsis, ChartNoAxesColumn, Gauge, BookOpen, ChevronDown, type LucideIcon } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { BalancePill } from "./onboarding";
import { Mark } from "./shell-mark";
import { SourceChip } from "./source-chip";
import { useLive, useMarket } from "@/lib/live";
import { StateBadge } from "./ui";
import { ThemeToggle } from "./theme";
import { DesertBanner } from "./desert";
import { useMode } from "@/lib/mode";


type Item = { href: string; label: string; icon: LucideIcon; mobile?: boolean };

/** Primary pages. On phones the ones marked mobile sit in the bottom bar. */
export const NAV: Item[] = [
  { href: "/app", label: "Markets", icon: LayoutGrid, mobile: true },
  { href: "/app/trade", label: "Trade", icon: CandlestickChart, mobile: true },
  { href: "/app/canaries", label: "Canaries", icon: Bird },
  { href: "/app/protect", label: "Protect", icon: ShieldCheck, mobile: true },
  { href: "/app/vault", label: "Vault", icon: Landmark },
  { href: "/app/portfolio", label: "Portfolio", icon: Wallet, mobile: true },
];

/** Everything else, behind a More menu. */
export const MORE: Item[] = [
  { href: "/app/risk", label: "Risk Feed", icon: Activity },
  { href: "/app/replay", label: "Replay Lab", icon: History },
  { href: "/app/metrics", label: "Metrics", icon: ChartNoAxesColumn },
  { href: "/app/status", label: "Status", icon: Gauge },
  { href: "/docs", label: "Docs", icon: BookOpen },
];

/** The More menu. Same items on desktop (top bar) and phones (bottom bar). */
function MoreMenu({ path, mobile = false }: { path: string; mobile?: boolean }) {
  const active = MORE.find((n) => isOn(path, n.href));
  const extra = mobile ? NAV.filter((n) => !n.mobile) : [];
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        {mobile ? (
          <button type="button" className={`flex flex-col items-center gap-1 py-2.5 text-[10px] outline-none ${active || extra.some((n) => isOn(path, n.href)) ? "font-medium text-ink" : "text-ink-3"}`}>
            <Ellipsis className="size-5" aria-hidden strokeWidth={1.8} />
            More
          </button>
        ) : (
          <button type="button" className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[13px] transition-colors data-[state=open]:bg-surface-3 data-[state=open]:text-ink ${active ? "bg-surface-3 font-medium text-ink" : "text-ink-2 hover:text-ink"}`}>
            {active?.label ?? "More"}
            <ChevronDown className="size-3.5" aria-hidden />
          </button>
        )}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content side={mobile ? "top" : "bottom"} align={mobile ? "end" : "center"} sideOffset={8} collisionPadding={12}
          className="z-50 min-w-52 rounded-2xl border border-line bg-surface p-1.5 shadow-[0_12px_40px_rgb(0_0_0/0.18)] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95">
          {mobile && <div className="px-2 pb-2 pt-1 sm:hidden"><ModeToggle /></div>}
          {[...extra, ...MORE].map((n) => {
            const Icon = n.icon;
            const on = isOn(path, n.href);
            return (
              <DropdownMenu.Item key={n.href} asChild>
                <Link href={n.href} aria-current={on ? "page" : undefined} className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm outline-none data-[highlighted]:bg-surface-3 ${on ? "font-medium text-ink" : "text-ink-2"}`}>
                  <Icon className="size-4" aria-hidden strokeWidth={1.8} />
                  {n.label}
                </Link>
              </DropdownMenu.Item>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const isOn = (path: string, href: string) => (href === "/app" ? path === "/app" || path === "/app/" : path.startsWith(href));

export { Mark };

export { SourceChip };

/** Compact live risk read-out for the top bar. */
function RiskTicker() {
  const m = useMarket("SOL-PERP");
  const { playing, setPlaying } = useLive();
  // Fixed size while loading so live data never shifts the bar.
  if (!m) return <div className="h-7 w-28 animate-pulse rounded-full bg-surface-3 motion-reduce:animate-none" aria-label="Loading risk ticker" />;
  return (
    <div className="flex min-w-0 items-center gap-2" aria-live="polite">
      <StateBadge state={m.now.state} live />
      <span className="hidden w-[168px] truncate font-mono text-[11px] text-ink-2 2xl:inline">
        SOL · risk {String(Math.round(m.now.ema * 100)).padStart(2, "\u2007")} · max {m.now.max_leverage.toFixed(1)}x
      </span>
      <button onClick={() => setPlaying(!playing)} className="hidden h-7 rounded-full border border-line px-2.5 font-mono text-[11px] text-ink-2 hover:border-line-2 hover:text-ink 2xl:inline" aria-label={playing ? "Pause live feed" : "Resume live feed"}>
        {playing ? "Pause" : "Play"}
      </button>
    </div>
  );
}

/** Simple / Pro switch. Remembered in this browser; new users start in Simple. */
function ModeToggle() {
  const { mode, setMode } = useMode();
  return (
    <div className="seg" role="group" aria-label="Interface mode">
      <button type="button" aria-pressed={mode === "simple"} onClick={() => setMode("simple")}>Simple</button>
      <button type="button" aria-pressed={mode === "pro"} onClick={() => setMode("pro")}>Pro</button>
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  return (
    <div className="min-h-dvh">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-bg">Skip to content</a>
      {/* Slim terminal-style top bar: logo, pages, then status and controls. */}
      <header className="sticky top-0 z-30 border-b border-line bg-bg/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1600px] items-center gap-4 px-4 md:px-6">
          <Link href="/" className="flex shrink-0 items-center gap-2" aria-label="Canary Markets home">
            <Mark className="size-7" />
            <span className="hidden font-display text-[17px] font-semibold tracking-tight sm:inline">Canary</span>
          </Link>
          <nav className="mx-auto hidden items-center gap-0.5 lg:flex" aria-label="Primary">
            {NAV.map((n) => {
              const on = isOn(path, n.href);
              return (
                <Link key={n.href} href={n.href} aria-current={on ? "page" : undefined}
                  className={`relative rounded-full px-3 py-1.5 text-[13px] transition-colors ${on ? "bg-surface-3 font-medium text-ink" : "text-ink-2 hover:text-ink"}`}>
                  {n.label}
                </Link>
              );
            })}
            <MoreMenu path={path} />
          </nav>
          <div className="ml-auto flex shrink-0 items-center gap-2 lg:ml-0">
            <span className="hidden xl:inline-flex"><SourceChip /></span>
            <RiskTicker />
            <BalancePill />
            <span className="hidden sm:inline-flex"><ModeToggle /></span>
            <ThemeToggle />
            <WalletButton />
          </div>
        </div>
        <DesertBanner />
      </header>
      <main id="main" className="mx-auto max-w-[1600px] px-4 pb-24 pt-6 md:px-6 lg:pb-10">
        {/* Pages render on the client; reserving a screen of height keeps the note below from jumping as they fill in. */}
        <div className="min-h-[calc(100svh-3.5rem)]">{children}</div>
        <p className="mt-12 border-t border-line pt-4 text-xs leading-relaxed text-ink-3">
          Devnet only, test tokens only. Until the indexer is connected, screens stream the protocol simulator and say so. Charts by{" "}
          <a href="https://www.tradingview.com/" className="underline hover:text-ink" target="_blank" rel="noreferrer">TradingView</a>.
        </p>
      </main>
      {/* Mobile: bottom navigation, reachable one-handed. */}
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-bg/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden" aria-label="Primary mobile">
        {NAV.filter((n) => n.mobile).map((n) => {
          const on = isOn(path, n.href);
          const Icon = n.icon;
          return (
            <Link key={n.href} href={n.href} aria-current={on ? "page" : undefined} className={`flex flex-col items-center gap-1 py-2.5 text-[10px] ${on ? "font-medium text-ink" : "text-ink-3"}`}>
              <Icon className="size-5" aria-hidden strokeWidth={on ? 2.2 : 1.8} />
              {n.label}
            </Link>
          );
        })}
        <MoreMenu path={path} mobile />
      </nav>
    </div>
  );
}

export function PageHead({ tag, title, children, right }: { tag: string; title: string; children?: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-6 animate-rise">
      <div className="max-w-2xl">
        <p className="tag mb-3">{tag}</p>
        <h1 className="text-balance font-display text-4xl font-semibold tracking-[-0.035em] md:text-5xl">{title}</h1>
        {children && <p className="mt-3 text-[15px] leading-relaxed text-ink-2">{children}</p>}
      </div>
      {right}
    </div>
  );
}
