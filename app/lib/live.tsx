"use client";

// The live feed. Until the programs are deployed to devnet, the app streams
// the simulator's demo scenario as if it were live, and says so in the UI.
// Every number shown comes from the Rust protocol logic in canary-math.

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { loadReplay, type Replay, type Sample, type SimEvent } from "./replay";

export interface MarketFeed {
  symbol: string;
  replay: Replay;
  /** Display price scale: every replay is simulated around $150. */
  scale: number;
}

interface LiveCtx {
  ready: boolean;
  markets: MarketFeed[];
  /** Index into samples, advancing in real time. */
  idx: number;
  playing: boolean;
  setPlaying: (p: boolean) => void;
  seek: (i: number) => void;
  speed: number;
  setSpeed: (s: number) => void;
}

const Ctx = createContext<LiveCtx | null>(null);

const FEEDS: [string, string, number][] = [
  ["SOL-PERP", "demo-drift", 1],
  ["BTC-PERP", "flash-crash", 640],
  ["ETH-PERP", "bad-print", 24],
  ["JUP-PERP", "thin-pump", 0.006],
];

export function LiveProvider({ children }: { children: ReactNode }) {
  const [markets, setMarkets] = useState<MarketFeed[]>([]);
  const [idx, setIdx] = useState(100);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);

  useEffect(() => {
    Promise.all(FEEDS.map(async ([symbol, id, scale]) => ({ symbol, scale, replay: await loadReplay(id) })))
      .then(setMarkets)
      .catch((e) => console.error(e));
  }, []);

  const len = markets[0]?.replay.on.samples.length ?? 0;
  useEffect(() => {
    if (!playing || !len) return;
    const h = setInterval(() => setIdx((i) => (i + 1) % len), 1000 / speed);
    return () => clearInterval(h);
  }, [playing, len, speed]);

  const value = useMemo(
    () => ({ ready: markets.length > 0, markets, idx, playing, setPlaying, seek: setIdx, speed, setSpeed }),
    [markets, idx, playing, speed],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLive() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useLive outside LiveProvider");
  return c;
}

export interface MarketView {
  symbol: string;
  scale: number;
  replay: Replay;
  now: Sample;
  prev: Sample;
  history: Sample[];
  events: SimEvent[];
}

/** Current view of one market at the live index. */
export function useMarket(symbol = "SOL-PERP"): MarketView | null {
  const { markets, idx } = useLive();
  const m = markets.find((x) => x.symbol === symbol) ?? markets[0];
  return useMemo(() => {
    if (!m) return null;
    const s = m.replay.on.samples;
    const i = Math.min(idx, s.length - 1);
    const now = s[i];
    return {
      symbol: m.symbol,
      scale: m.scale,
      replay: m.replay,
      now,
      prev: s[Math.max(0, i - 1)],
      history: s.slice(0, i + 1),
      events: m.replay.on.events.filter((e) => e.t <= now.t),
    };
  }, [m, idx]);
}
