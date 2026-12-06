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
