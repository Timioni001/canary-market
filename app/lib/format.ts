// Price formatting that suits every coin, from BTC to sub-cent memecoins.

/** Decimal places that keep about four significant digits: 2 from $100, 4 from $1, more below. */
export function priceDecimals(v: number): number {
  const a = Math.abs(v);
  if (!(a > 0) || a >= 100) return 2;
  if (a >= 1) return 4;
  return Math.min(12, Math.ceil(-Math.log10(a)) + 3);
}

/** A dollar price without the $ sign: whole dollars from $1,000, never exponent notation. */
export function fmtPrice(v: number): string {
  if (!Number.isFinite(v)) return "n/a";
  const a = Math.abs(v);
  if (a >= 1000) return v.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (a >= 10) return v.toFixed(2);
  return v.toFixed(priceDecimals(v));
}
