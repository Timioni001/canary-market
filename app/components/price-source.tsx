"use client";

import { useEffect, useState } from "react";
import { useLive } from "@/lib/live";
import { PYTH_FEEDS, isFresh } from "@/lib/pyth";
import { explorer } from "@/lib/site";

function useNowSecs() {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const h = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(h);
  }, []);
  return now;
}

function ago(secs: number) {
  const s = Math.max(0, Math.round(secs));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

/**
 * Where prices come from. With a symbol: that feed and its age, linked to the
 * price account on the explorer. Without: one line for a list of markets.
 */
export function PriceSource({ symbol, className = "" }: { symbol?: string; className?: string }) {
  const { prices } = useLive();
  const now = useNowSecs();
  const base = `font-mono text-[11px] text-ink-3 ${className}`;

  if (symbol) {
    const feed = PYTH_FEEDS[symbol];
    const p = prices[symbol];
    if (!feed || !isFresh(p, now)) return <span className={base}>Simulated price</span>;
    return (
      <a href={explorer(feed.account)} target="_blank" rel="noreferrer" className={`${base} link-underline hover:text-ink`} title="Pyth price account on Solana devnet">
        Pyth {feed.pair} · {ago(now - p.publishTime)}
      </a>
    );
  }

  const live = Object.keys(PYTH_FEEDS).some((s) => isFresh(prices[s], now));
  return (
    <p className={base}>
      {live
        ? <>Prices live from <a href="https://www.pyth.network/" target="_blank" rel="noreferrer" className="link-underline hover:text-ink">Pyth</a> on Solana devnet. Oracle incidents and risk numbers are simulated.</>
        : <>Live prices are unavailable right now, so prices are simulated.</>}
    </p>
  );
}
