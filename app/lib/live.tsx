"use client";

// The live feed. Prices are live from Pyth. Until the keeper runs on devnet,
// the oracle incidents and the risk numbers around them stream from the
// simulator's replays, and the UI says so. Every risk number comes from the
// Rust protocol logic in canary-math.
//
// Four featured markets carry the protocol simulation and the devnet
// programs. The catalog adds every other coin with a fresh Pyth price, for
// paper trading. Those coins reuse the four replays, each starting at its own
// point, so their incidents do not move in step.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { loadReplay, type Replay, type Sample, type SimEvent } from "./replay";
import { PYTH_FEEDS, fetchLivePrices, isFresh, type LivePrice } from "./pyth";
import { apiHasPrices, fetchApiPrices, loadCatalog, perpSymbol } from "./catalog";

export interface MarketFeed {
  symbol: string;
  name: string;
  replay: Replay;
  /** Price scale without a live price: every replay is simulated around $150. 0 for catalog coins, which need a live price to be listed. */
  scale: number;
  /** How far ahead of the live index this market's replay runs. 0 for featured markets. */
  offset: number;
  featured: boolean;
}

/** Where live prices come from: the API Worker (every coin) or Pyth's devnet accounts (a few coins). */
export type PriceSourceKind = "api" | "devnet" | null;

/** How often live prices are read. Pyth's sponsored devnet feeds update every few seconds. */
const PRICE_POLL_MS = 5000;
/** Waiting longer than this for the first price, the app shows simulated prices. */
const PRICE_WAIT_MS = 4000;

interface LiveCtx {
  /** True once every featured market has loaded. */
  ready: boolean;
  /** The featured markets, or empty until all have loaded (so lists never grow in place). */
  markets: MarketFeed[];
  /** Featured markets loaded so far; the market on screen loads first. */
  loaded: MarketFeed[];
  /** Every tradable market: the featured ones, then each coin with a fresh price. Empty until final. */
  catalog: MarketFeed[];
  /** Index into samples, advancing in real time. */
  idx: number;
  playing: boolean;
  setPlaying: (p: boolean) => void;
  seek: (i: number) => void;
  speed: number;
  setSpeed: (s: number) => void;
  /** Live Pyth prices by market symbol. Only fresh ones are used. */
  prices: Record<string, LivePrice>;
  priceSource: PriceSourceKind;
  /**
   * Multiplier from replay units to dollars at the live index. With a live
   * price, the reference equals the Pyth price and the trading feed sits at
   * the replay's simulated drift from it.
   */
  scaleOf: (m: MarketFeed) => number;
}

const Ctx = createContext<LiveCtx | null>(null);

const FEEDS: readonly [symbol: string, name: string, replay: string, scale: number][] = [
  ["SOL-PERP", "Solana", "demo-drift", 1],
  ["BTC-PERP", "Bitcoin", "flash-crash", 640],
  ["ETH-PERP", "Ethereum", "bad-print", 24],
  ["JUP-PERP", "Jupiter", "thin-pump", 0.006],
];

const NONE: MarketFeed[] = [];

/** Featured market symbols in display order, known before any data loads. */
export const SYMBOLS = FEEDS.map(([s]) => s);

/** Coins listed without the API Worker: the ones Pyth updates on devnet. */
const DEVNET_ENTRIES = Object.entries(PYTH_FEEDS).map(([symbol, f]) => ({ symbol, name: f.name }));

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Index into a market's samples at the live index. */
export function sampleIndex(m: MarketFeed, idx: number): number {
  const n = m.replay.on.samples.length;
  return m.offset ? (idx + m.offset) % n : Math.min(idx, n - 1);
}

export function sampleAt(m: MarketFeed, idx: number): Sample {
  return m.replay.on.samples[sampleIndex(m, idx)];
}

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
    const load = ([symbol, name, id, scale]: (typeof FEEDS)[number]) =>
      loadReplay(id).then((replay): MarketFeed => ({ symbol, name, scale, replay, offset: 0, featured: true }));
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
  // The API Worker serves every coin once it holds a Pyth key (its /health
  // says so). Otherwise the app reads Pyth's devnet accounts for the visit.
  const [prices, setPrices] = useState<Record<string, LivePrice>>({});
  const [priceSource, setPriceSource] = useState<PriceSourceKind>(null);
  const [entries, setEntries] = useState(DEVNET_ENTRIES);
  const [pricesSettled, setPricesSettled] = useState(false);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    let useApi: boolean | null = null;
    let haveCatalog = false;
    const wait = setTimeout(() => setPricesSettled(true), PRICE_WAIT_MS);
    const poll = async () => {
      if (busy) return;
      busy = true;
      clearTimeout(timer);
      let next: Record<string, LivePrice> | null = null;
      let source: PriceSourceKind = null;
      useApi ??= await apiHasPrices();
      if (useApi) {
        try {
          const r = await fetchApiPrices();
          if (r.kind === "offline") useApi = false;
          else {
            next = r.prices;
            source = "api";
            if (!haveCatalog) {
              // Load the names before the list settles, so it does not grow in place.
              const all = await loadCatalog().catch(() => null);
              if (all && alive) {
                haveCatalog = true;
                setEntries(all.map((e) => ({ symbol: perpSymbol(e.s), name: e.n })));
              }
            }
          }
        } catch {
          /* the Worker is unreachable: read devnet this round */
        }
      }
      if (!next) {
        try {
          next = await fetchLivePrices();
          source = "devnet";
        } catch {
          /* keep the last prices; they are dropped once stale */
        }
      }
      busy = false;
      if (!alive) return;
      if (next) {
        const fresh = next;
        setPrices((prev) => ({ ...prev, ...fresh }));
        setPriceSource(source);
      }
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
    return p.price / sampleAt(m, idx).reference;
  }, [prices, idx]);

  const len = markets[0]?.replay.on.samples.length ?? 0;
  useEffect(() => {
    if (!playing || !len || !settled) return;
    const h = setInterval(() => setIdx((i) => (i + 1) % len), 1000 / speed);
    return () => clearInterval(h);
  }, [playing, len, speed, settled]);

  const all = pricesSettled && markets.length === FEEDS.length;
  const shown = pricesSettled ? markets : NONE;

  // Catalog coins borrow a featured replay, picked and offset by a hash of the symbol.
  const extra = useMemo(() => {
    if (markets.length !== FEEDS.length) return NONE;
    const featured = new Set(SYMBOLS);
    return entries.filter((e) => !featured.has(e.symbol)).map((e): MarketFeed => {
      const h = hash(e.symbol);
      const replay = markets[h % markets.length].replay;
      return { symbol: e.symbol, name: e.name, replay, scale: 0, offset: 1 + ((h >>> 8) % (replay.on.samples.length - 1)), featured: false };
    });
  }, [markets, entries]);

  const catalog = useMemo(
    () => (all ? [...markets, ...extra.filter((m) => isFresh(prices[m.symbol]))] : NONE),
    [all, markets, extra, prices],
  );

  const value = useMemo(
    () => ({ ready: all, markets: all ? shown : NONE, loaded: shown, catalog, idx, playing, setPlaying, seek: setIdx, speed, setSpeed, prices, priceSource, scaleOf }),
    [all, shown, catalog, idx, playing, speed, prices, priceSource, scaleOf],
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
  name: string;
  featured: boolean;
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

/**
 * Current view of one market at the live index. A featured symbol resolves as
 * soon as its replay loads; any other waits for the catalog, then falls back
 * to the first featured market if the coin has no live price.
 */
export function useMarket(symbol = "SOL-PERP"): MarketView | null {
  const { loaded, catalog, ready, idx, prices, scaleOf } = useLive();
  const m = catalog.find((x) => x.symbol === symbol)
    ?? loaded.find((x) => x.symbol === symbol)
    ?? (ready || SYMBOLS.includes(symbol) ? loaded[0] : undefined);
  return useMemo(() => {
    if (!m) return null;
    const s = m.replay.on.samples;
    const i = sampleIndex(m, idx);
    const now = s[i];
    const p = prices[m.symbol];
    return {
      symbol: m.symbol,
      name: m.name,
      featured: m.featured,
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
