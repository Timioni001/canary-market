/**
 * Float pm-AMM helpers for sizing orders off-chain (the program enforces
 * max_cost / min_out against the fixed-point curve, so these only need to
 * be close). Same normal CDF approximation as canary-math.
 */
export const pdf = (u: number) => Math.exp(-0.5 * u * u) / Math.sqrt(2 * Math.PI);

export function cdf(u: number): number {
  const a = Math.abs(u);
  const t = 1 / (1 + 0.2316419 * a);
  const poly = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const upper = 1 - pdf(a) * poly;
  return u < 0 ? 1 - upper : upper;
}

const RAW = 1e12;

/** YES price of a pool account (raw 1e12 `u` field). */
export const poolPriceYes = (uRaw: bigint | number): number => cdf(Number(uRaw) / RAW);

/**
 * Shares to request so the cost stays under `budget` (token units), with a
 * slippage haircut. Marginal price rises as you buy, so the average price
 * is above spot; `haircut` absorbs that.
 */
export function sharesForBudget(budget: bigint, priceYes: number, haircut = 0.8): bigint {
  if (budget <= 0n || priceYes <= 0 || priceYes >= 1) return 0n;
  return BigInt(Math.floor((Number(budget) / priceYes) * haircut));
}

/**
 * Off-chain view of a canary pool's market maker. Mirrors the program's
 * `backend` module: `ammKind` 0 is the native pm-AMM (an implementation of
 * Paradigm's published pm-AMM design for outcome tokens). An external AMM
 * program adds a quoter here and nothing else in the client changes.
 */
export interface CanaryAmm {
  /** YES price of a decoded pool account. */
  priceYes(pool: { u: { toString(): string } }): number;
  /** Shares to request for a budget (token units) at a given YES price. */
  sharesForBudget(budget: bigint, priceYes: number, haircut?: number): bigint;
}

export const NATIVE_PM_AMM: CanaryAmm = {
  priceYes: (pool) => poolPriceYes(BigInt(pool.u.toString())),
  sharesForBudget,
};

/** The quoter for a pool's `ammKind` (0 when the field is absent). */
export function ammFor(pool: { ammKind?: number }): CanaryAmm {
  const kind = pool.ammKind ?? 0;
  if (kind === 0) return NATIVE_PM_AMM;
  throw new Error(`AMM backend ${kind} is not supported by this client`);
}
