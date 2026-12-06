// Client-side quoting math. A float port of the canary-math crate's pm-AMM
// curve and hedge optimizer, used only for previews in the UI. The protocol
// (and the simulator that produced the replay data) uses the fixed-point Rust
// implementation; on-chain execution enforces slippage bounds against it.

export const P_MIN = 0.001;
export const P_MAX = 0.999;

export function pdf(u: number): number {
  return Math.exp(-0.5 * u * u) / Math.sqrt(2 * Math.PI);
}

/** Abramowitz-Stegun 26.2.17, same approximation as the Rust crate. */
export function cdf(u: number): number {
  const a = Math.abs(u);
  const t = 1 / (1 + 0.2316419 * a);
  const poly = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const upper = 1 - pdf(a) * poly;
  return u < 0 ? 1 - upper : upper;
}

export function invCdf(p: number): number {
  if (p <= 0 || p >= 1) throw new Error("invCdf domain");
  let lo = -4, hi = 4;
  for (let k = 0; k < 80; k++) {
    const mid = (lo + hi) / 2;
    if (cdf(mid) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** y(u) / L and x(u) / L from the pm-AMM invariant. */
export const yUnit = (u: number) => u * cdf(u) + pdf(u);
export const xUnit = (u: number) => yUnit(u) - u;

export type Side = "yes" | "no";

export interface PmPool {
  /** Effective liquidity L_t. */
  l: number;
  /** Score variable; YES price = cdf(u). */
  u: number;
}

export function poolAt(price: number, l: number): PmPool {
  return { l, u: invCdf(Math.min(P_MAX, Math.max(P_MIN, price))) };
}

export const priceOf = (p: PmPool, side: Side) => (side === "yes" ? cdf(p.u) : 1 - cdf(p.u));

/** Collateral to buy exactly `shares` of `side`. Closed form. */
export function quoteBuy(p: PmPool, side: Side, shares: number): number {
  const du = shares / p.l;
  if (side === "yes") return p.l * (yUnit(p.u + du) - yUnit(p.u));
  return p.l * (xUnit(p.u - du) - xUnit(p.u));
}

/** Collateral received for selling exactly `shares` of `side`. */
export function quoteSell(p: PmPool, side: Side, shares: number): number {
  const du = shares / p.l;
  if (side === "yes") return p.l * (yUnit(p.u) - yUnit(p.u - du));
  return p.l * (xUnit(p.u) - xUnit(p.u + du));
}

/** Shares buyable for `collateral` (bisection on the closed-form cost). */
export function sharesFor(p: PmPool, side: Side, collateral: number): number {
  let lo = 0, hi = collateral / Math.max(priceOf(p, side), P_MIN);
  for (let k = 0; k < 80; k++) {
    const mid = (lo + hi) / 2;
    const next = { ...p, u: side === "yes" ? p.u + mid / p.l : p.u - mid / p.l };
    const ok = cdf(next.u) > P_MIN && cdf(next.u) < P_MAX && quoteBuy(p, side, mid) <= collateral;
    if (ok) lo = mid;
    else hi = mid;
  }
  return lo;
}

export function afterBuy(p: PmPool, side: Side, shares: number): PmPool {
  return { ...p, u: side === "yes" ? p.u + shares / p.l : p.u - shares / p.l };
}

// ---------------------------------------------------------------- hedging

export interface Scenario { driftBps: number; loss: number }
export interface Offer { thresholdBps: number; price: number }
export interface HedgePlan {
  thresholds: number[];
  shares: number[];
  required: number[];
  cost: number;
  expectedLoss: number;
  worstLoss: number;
}

export function lossAt(s: Scenario[], d: number): number {
  if (!s.length) return 0;
  if (d <= s[0].driftBps) return s[0].driftBps === 0 ? s[0].loss : (s[0].loss * d) / s[0].driftBps;
  for (let k = 1; k < s.length; k++) {
    if (d <= s[k].driftBps) {
      const t = (d - s[k - 1].driftBps) / Math.max(1, s[k].driftBps - s[k - 1].driftBps);
      return s[k - 1].loss + (s[k].loss - s[k - 1].loss) * t;
    }
  }
  return s[s.length - 1].loss;
}

/** Same greedy LP solution as canary_math::hedge::optimize. */
export function optimizeHedge(s: Scenario[], offers: Offer[], alpha: number, worst: number): HedgePlan {
  const n = offers.length;
  const shares = new Array(n).fill(0);
  const required = new Array(n).fill(0);
  let prev = 0, cheapest = 0;
  for (let k = 0; k < n; k++) {
    const next = k + 1 < n ? offers[k + 1].thresholdBps : Math.max(worst, offers[k].thresholdBps);
    const req = Math.max(prev, alpha * lossAt(s, next));
    required[k] = req;
    if (offers[k].price < offers[cheapest].price) cheapest = k;
    shares[cheapest] += req - prev;
    prev = req;
  }
  const cost = shares.reduce((a, sh, k) => a + sh * offers[k].price, 0);
  let el = 0, pPrev = 1;
  const pc = offers.map((o) => (pPrev = Math.min(o.price, pPrev)));
  for (let k = 0; k < n; k++) {
    const mass = Math.max(0, pc[k] - (k + 1 < n ? pc[k + 1] : 0));
    const next = k + 1 < n ? offers[k + 1].thresholdBps : Math.max(worst, offers[k].thresholdBps);
    el += mass * lossAt(s, next);
  }
  return { thresholds: offers.map((o) => o.thresholdBps), shares, required, cost, expectedLoss: el, worstLoss: lossAt(s, worst) };
}

/** Loss curve for a leveraged perp position (same as perp_loss_curve). */
export function perpLossCurve(notional: number, equity: number, mmWeight: number, liqFee: number, drifts: number[]): Scenario[] {
  return drifts.map((d) => {
    const move = (notional * d) / 10_000;
    const liq = equity - move < notional * mmWeight ? notional * liqFee : 0;
    return { driftBps: d, loss: Math.min(equity, move + liq) };
  });
}

// ---------------------------------------------------------------- format

export function money(v: number, digits = 1): string {
  const a = Math.abs(v), s = v < 0 ? "-" : "";
  if (a === 0) return "$0";
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `${s}$${(a / 1e3).toFixed(digits)}k`;
  return `${s}$${a.toLocaleString("en-US", a < 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 })}`;
}

export const pct = (p: number, d = 1) => `${(p * 100).toFixed(d)}%`;

export function clock(t: number): string {
  const m = Math.floor(t / 60), s = Math.floor(t % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
