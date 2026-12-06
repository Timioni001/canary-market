/**
 * Off-chain estimate of margin account health, mirroring
 * perp_engine::engine::health (portfolio margin, maintenance weights
 * scaled by the live margin multiplier). Used by keepers to find
 * liquidation candidates and by the UI; the program re-checks on-chain.
 */
import { abs, mulDown, mulUp, fromBps, SCALE, ceilDiv } from "./fp.ts";

export interface MarketRiskView {
  index: number;
  mark: bigint; // Fp
  mmWeight: bigint; // Fp
  imWeight: bigint; // Fp
  maxLeverage: bigint; // Fp
  marginMult: bigint; // Fp
  cumFunding: bigint; // Fp
}

export interface SlotView {
  market: number;
  base: bigint;
  quote: bigint;
  lastCumFunding: bigint;
}

export interface HealthView {
  equity: bigint;
  maintenance: bigint;
  initial: bigint;
  notional: bigint;
}

const max = (a: bigint, b: bigint) => (a > b ? a : b);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

export function effectiveIm(r: MarketRiskView): bigint {
  const levFloor = r.maxLeverage > 0n ? ceilDiv(SCALE * SCALE, r.maxLeverage) : SCALE;
  return mulUp(max(r.imWeight, levFloor), max(r.marginMult, SCALE));
}

export function effectiveMm(r: MarketRiskView): bigint {
  return min(mulUp(r.mmWeight, max(r.marginMult, SCALE)), effectiveIm(r));
}

export function health(collateral: bigint, slots: SlotView[], views: MarketRiskView[]): HealthView {
  const h: HealthView = { equity: collateral, maintenance: 0n, initial: 0n, notional: 0n };
  for (const s of slots) {
    if (s.base === 0n) continue;
    const r = views.find((v) => v.index === s.market);
    if (!r) throw new Error(`missing market ${s.market}`);
    const n = mulUp(abs(s.base), r.mark);
    const funding = mulUp(s.base, r.cumFunding - s.lastCumFunding);
    h.equity += mulDown(s.base, r.mark) - s.quote - funding;
    h.maintenance += mulUp(n, effectiveMm(r));
    h.initial += mulUp(n, effectiveIm(r));
    h.notional += n;
  }
  return h;
}

export const isLiquidatable = (h: HealthView) => h.maintenance > 0n && h.equity < h.maintenance;

/** equity / maintenance as a float, Infinity when flat. */
export const marginRatio = (h: HealthView) => (h.maintenance === 0n ? Infinity : Number((h.equity * 10_000n) / h.maintenance) / 10_000);

export const DEFAULT_WEIGHTS = { im: fromBps(500), mm: fromBps(300) };
