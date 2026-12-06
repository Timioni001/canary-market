"use client";

// The live feed. Prices are live from Pyth on Solana devnet. Until the
// keeper runs on devnet, the oracle incidents and the risk numbers around
// them stream from the simulator's replays, and the UI says so. Every risk
// number comes from the Rust protocol logic in canary-math.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { loadReplay, type Replay, type Sample, type SimEvent } from "./replay";
import { fetchLivePrices, isFresh, type LivePrice } from "./pyth";

export interface MarketFeed {
  symbol: string;
  replay: Replay;
  /** Fallback price scale when no live price is available: every replay is simulated around $150. */
  scale: number;
}

/** How often live prices are read. Pyth's sponsored devnet feeds update every few seconds. */
const PRICE_POLL_MS = 5000;
/** Waiting longer than this for the first price, the app shows simulated prices. */
const PRICE_WAIT_MS = 4000;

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
  /** Live Pyth prices by market symbol. Only fresh ones are used. */
  prices: Record<string, LivePrice>;
  /**
   * Multiplier from replay units to dollars at the live index. With a live
   * price, the reference equals the Pyth price and the trading feed sits at
   * the replay's simulated drift from it.
   */
  scaleOf: (m: MarketFeed) => number;
}

const Ctx = createContext<LiveCtx | null>(null);

const FEEDS: readonly [string, string, number][] = [
  ["SOL-PERP", "demo-drift", 1],
  ["BTC-PERP", "flash-crash", 640],
  ["ETH-PERP", "bad-print", 24],
  ["JUP-PERP", "thin-pump", 0.006],
];

const NONE: MarketFeed[] = [];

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

  // Live prices. Markets stay hidden until the first read settles, so a
  // simulated price never flashes before the real one, or a slow RPC times out.
  const [prices, setPrices] = useState<Record<string, LivePrice>>({});
  const [pricesSettled, setPricesSettled] = useState(false);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    const wait = setTimeout(() => setPricesSettled(true), PRICE_WAIT_MS);
    const poll = async () => {
      if (busy) return;
      busy = true;
      clearTimeout(timer);
      try {
        const next = await fetchLivePrices();
        if (alive) setPrices((prev) => ({ ...prev, ...next }));
      } catch {
        /* keep the last prices; they are dropped once stale */
      }
      busy = false;
      if (!alive) return;
      setPricesSettled(true);
      clearTimeout(wait);
      // Hidden tabs stop polling; coming back reads again at once.
      if (!document.hidden) timer = setTimeout(poll, PRICE_POLL_MS);
    };
    const onVisible = () => {
      if (!document.hidden) void poll();
    };
    void poll();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearTimeout(timer);
      clearTimeout(wait);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const scaleOf = useCallback((m: MarketFeed) => {
    const p = prices[m.symbol];
    if (!isFresh(p)) return m.scale;
    const s = m.replay.on.samples;
    return p.price / s[Math.min(idx, s.length - 1)].reference;
  }, [prices, idx]);

  const len = markets[0]?.replay.on.samples.length ?? 0;
  useEffect(() => {
    if (!playing || !len || !settled) return;
    const h = setInterval(() => setIdx((i) => (i + 1) % len), 1000 / speed);
    return () => clearInterval(h);
  }, [playing, len, speed, settled]);

  const shown = pricesSettled ? markets : NONE;
  const all = shown.length === FEEDS.length;
  const value = useMemo(
    () => ({ ready: all, markets: all ? shown : [], loaded: shown, idx, playing, setPlaying, seek: setIdx, speed, setSpeed, prices, scaleOf }),
    [all, shown, idx, playing, speed, prices, scaleOf],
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
  /** Replay units to dollars at this sample; see scaleOf. */
  scale: number;
  /** The live Pyth price behind scale, or null when prices are simulated. */
  live: LivePrice | null;
  replay: Replay;
  now: Sample;
  prev: Sample;
  history: Sample[];
  events: SimEvent[];
}

/** Current view of one market at the live index. */
export function useMarket(symbol = "SOL-PERP"): MarketView | null {
  const { loaded, idx, prices, scaleOf } = useLive();
  const m = loaded.find((x) => x.symbol === symbol) ?? loaded[0];
  return useMemo(() => {
    if (!m) return null;
    const s = m.replay.on.samples;
    const i = Math.min(idx, s.length - 1);
    const now = s[i];
    const p = prices[m.symbol];
    return {
      symbol: m.symbol,
      scale: scaleOf(m),
      live: isFresh(p) ? p : null,
      replay: m.replay,
      now,
      prev: s[Math.max(0, i - 1)],
      history: s.slice(0, i + 1),
      events: m.replay.on.events.filter((e) => e.t <= now.t),
    };
  }, [m, idx, prices, scaleOf]);
}
