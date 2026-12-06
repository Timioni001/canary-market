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
  /** True once every market has loaded. */
  ready: boolean;
  /** Every market, or empty until all have loaded (so lists never grow in place). */
  markets: MarketFeed[];
  /** Whatever has loaded so far; the market on screen loads first. */
  loaded: MarketFeed[];
  /** Index into samples, advancing in real time. */
  idx: number;
  playing: boolean;
  setPlaying: (p: boolean) => void;
  seek: (i: number) => void;
  speed: number;
  setSpeed: (s: number) => void;
}

const Ctx = createContext<LiveCtx | null>(null);

const FEEDS: readonly [string, string, number][] = [
  ["SOL-PERP", "demo-drift", 1],
  ["BTC-PERP", "flash-crash", 640],
  ["ETH-PERP", "bad-print", 24],
  ["JUP-PERP", "thin-pump", 0.006],
];

/** Market symbols in display order, known before any data loads. */
export const SYMBOLS = FEEDS.map(([s]) => s);

export function LiveProvider({ children }: { children: ReactNode }) {
  const [markets, setMarkets] = useState<MarketFeed[]>([]);
  const [idx, setIdx] = useState(100);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);

  useEffect(() => {
    // Load the market on screen first; the others once the browser is idle,
    // so the first render does not wait on parsing every feed.
    const wanted = new URLSearchParams(window.location.search).get("m") ?? "SOL-PERP";
    const first = Math.max(0, FEEDS.findIndex(([s]) => s === wanted));
    const load = ([symbol, id, scale]: (typeof FEEDS)[number]) => loadReplay(id).then((replay) => ({ symbol, scale, replay }));
    let alive = true;
    load(FEEDS[first])
      .then((m) => {
        if (!alive) return;
        setMarkets([m]);
        const rest = () =>
          Promise.all(FEEDS.map((f, k) => (k === first ? Promise.resolve(m) : load(f))))
            .then((all) => alive && setMarkets(all));
        const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
        if (w.requestIdleCallback) w.requestIdleCallback(() => void rest().catch(console.error), { timeout: 2000 });
        else setTimeout(() => void rest().catch(console.error), 300);
      })
      .catch((e) => console.error(e));
    return () => { alive = false; };
  }, []);

  // The live tick is not needed for the first paint, so it starts once the
  // page has loaded and the browser is idle.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
    const go = () => (w.requestIdleCallback ? w.requestIdleCallback(() => setSettled(true), { timeout: 3000 }) : setTimeout(() => setSettled(true), 500));
    if (document.readyState === "complete") go();
    else window.addEventListener("load", go, { once: true });
    return () => window.removeEventListener("load", go);
  }, []);

  const len = markets[0]?.replay.on.samples.length ?? 0;
  useEffect(() => {
    if (!playing || !len || !settled) return;
    const h = setInterval(() => setIdx((i) => (i + 1) % len), 1000 / speed);
    return () => clearInterval(h);
  }, [playing, len, speed, settled]);

  const all = markets.length === FEEDS.length;
  const value = useMemo(
    () => ({ ready: all, markets: all ? markets : [], loaded: markets, idx, playing, setPlaying, seek: setIdx, speed, setSpeed }),
    [all, markets, idx, playing, speed],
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
  const { loaded, idx } = useLive();
  const m = loaded.find((x) => x.symbol === symbol) ?? loaded[0];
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
