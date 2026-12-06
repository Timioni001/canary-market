/**
 * Agent trading rules. Pure functions over observed prices, so they can be
 * tested and tuned off-chain. Agents keep the devnet markets realistic: a
 * book with depth, flow that moves the mark, canary odds that respond to
 * volatility and to feed trouble, and hedgers that buy protection.
 */
import { cdf } from "../../client/amm.ts";

export interface Quote { side: 0 | 1; price: number; size: number }

/**
 * Market maker: `levels` quotes per side around `mid`, widening by
 * `stepBps` per level, skewed against inventory so the maker leans back
 * toward flat. Spreads widen with the risk state: makers pull back when
 * the feed is in trouble, as real ones do.
 */
export function mmQuotes(o: { mid: number; spreadBps: number; stepBps: number; levels: number; size: number; inventory: number; maxInventory: number; riskState: number }): Quote[] {
  const widen = [1, 1.6, 3, 6][o.riskState] ?? 6;
  const skew = Math.max(-1, Math.min(1, o.inventory / o.maxInventory));
  const out: Quote[] = [];
  for (let l = 0; l < o.levels; l++) {
    const half = ((o.spreadBps / 2 + l * o.stepBps) * widen) / 10_000;
    // Long inventory: lower both quotes (sell more readily, buy less eagerly).
    const shift = -skew * (o.spreadBps / 2 / 10_000);
    const bidSize = o.size * (skew > 0 ? 1 - skew : 1);
    const askSize = o.size * (skew < 0 ? 1 + skew : 1);
    if (bidSize > 0) out.push({ side: 0, price: o.mid * (1 - half + shift), size: bidSize });
    if (askSize > 0) out.push({ side: 1, price: o.mid * (1 + half + shift), size: askSize });
  }
  return out;
}

/** Momentum: fast/slow EMA crossover with a dead band. +1 buy, -1 sell, 0 none. */
export function momentum(prices: number[], fast = 8, slow = 30, bandBps = 5): -1 | 0 | 1 {
  if (prices.length < slow) return 0;
  const ema = (n: number) => prices.reduce((e, p, i) => (i === 0 ? p : e + (2 / (n + 1)) * (p - e)), 0);
  const diff = (ema(fast) - ema(slow)) / ema(slow);
  return diff > bandBps / 10_000 ? 1 : diff < -bandBps / 10_000 ? -1 : 0;
}

/** Annualized-free per-second volatility from a price series sampled every `dt` seconds. */
export function realizedVol(prices: number[], dt: number): number {
  if (prices.length < 3) return 0;
  const r = prices.slice(1).map((p, i) => Math.log(p / prices[i]));
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  const v = r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1);
  return Math.sqrt(v / dt);
}

/**
 * Fair odds that the trading feed drifts at least `thresholdBps` from the
 * reference at some point in the next `horizonSecs`, if feed-vs-reference
 * deviation follows a driftless random walk with per-second vol `sigma`
 * from a current deviation `nowBps`. Reflection principle on both sides:
 * P(max |X| >= k) <= 2 * 2 (1 - Phi(k / (sigma sqrt T))), capped at 1.
 */
export function fairBreachOdds(thresholdBps: number, horizonSecs: number, sigma: number, nowBps = 0): number {
  const k = Math.max(0, (thresholdBps - Math.abs(nowBps)) / 10_000);
  if (k === 0) return 0.999;
  const s = sigma * Math.sqrt(horizonSecs);
  if (s <= 0) return 0.001;
  const one = 2 * (1 - cdf(k / s));
  return Math.min(0.999, Math.max(0.001, 2 * one));
}

/**
 * Canary market maker: trade toward fair odds when the pool is off by more
 * than `edge`. Returns YES buy (+), YES sell (-) or nothing, in shares.
 */
export function canaryTrade(pool: number, fair: number, edge: number, size: number): number {
  if (fair - pool > edge) return size;
  if (pool - fair > edge) return -size;
  return 0;
}

/**
 * Informed canary trader: sees the feed starting to diverge from the
 * reference (a widening, persistent deviation) before the market prices
 * it, and buys YES on short horizons. Returns the threshold to buy, or null.
 */
export function informedSignal(devHistoryBps: number[], thresholdsBps: number[], minStreak = 3): number | null {
  const n = devHistoryBps.length;
  if (n < minStreak + 1) return null;
  const recent = devHistoryBps.slice(-minStreak - 1);
  const rising = recent.every((d, i) => i === 0 || Math.abs(d) >= Math.abs(recent[i - 1]));
  const now = Math.abs(recent[recent.length - 1]);
  if (!rising || now < 50) return null;
  // Buy the lowest threshold still above the current deviation.
  return thresholdsBps.find((t) => t > now) ?? null;
}
