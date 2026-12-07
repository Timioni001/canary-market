/**
 * Reference price publisher (U2). A staked keeper posts the median of major
 * exchange tickers to oracle_aggregator::submit_price. The on-chain
 * reference is then the stake-weighted median of all publishers (plus
 * Switchboard when it is configured). Pyth is left out on purpose: the
 * reference exists to measure Pyth's drift.
 *
 * Public endpoints, no keys:
 *   Coinbase  GET https://api.exchange.coinbase.com/products/{SYM}-USD/ticker   -> { price }
 *   Kraken    GET https://api.kraken.com/0/public/Ticker?pair={SYM}USD          -> { result: { <pair>: { c: [last, vol] } } }
 *   Bitstamp  GET https://www.bitstamp.net/api/v2/ticker/{sym}usd/             -> { last }
 *   Gemini    GET https://api.gemini.com/v1/pubticker/{sym}usd                 -> { last }
 */

export const PRICE_DECIMALS = 9;
export const MIN_SOURCES = 2;

export interface Source { name: string; url: (sym: string) => string; parse: (j: any) => number } // eslint-disable-line @typescript-eslint/no-explicit-any

const krakenSym = (s: string) => (s === "BTC" ? "XBT" : s);

export const SOURCES: Source[] = [
  { name: "coinbase", url: (s) => `https://api.exchange.coinbase.com/products/${s}-USD/ticker`, parse: (j) => Number(j.price) },
  {
    name: "kraken",
    url: (s) => `https://api.kraken.com/0/public/Ticker?pair=${krakenSym(s)}USD`,
    parse: (j) => {
      if (j.error?.length) return NaN;
      const v = Object.values(j.result ?? {})[0] as { c?: string[] } | undefined;
      return Number(v?.c?.[0]);
    },
  },
  { name: "bitstamp", url: (s) => `https://www.bitstamp.net/api/v2/ticker/${s.toLowerCase()}usd/`, parse: (j) => Number(j.last) },
  { name: "gemini", url: (s) => `https://api.gemini.com/v1/pubticker/${s.toLowerCase()}usd`, parse: (j) => Number(j.last) },
];

/** Median of finite positive prices; the mean of the middle two for an even count. */
export function median(xs: number[]): number | null {
  const v = xs.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** A decimal price to the aggregator's 9-decimal integer, without float drift past 9 places. */
export function toFixed9(price: number): bigint {
  const [i, f = ""] = price.toFixed(PRICE_DECIMALS).split(".");
  return BigInt(i) * 10n ** BigInt(PRICE_DECIMALS) + BigInt(f.padEnd(PRICE_DECIMALS, "0"));
}

/** "SOL-PERP" -> "SOL". */
export const symbolOf = (marketId: string) => marketId.replace(/\0+$/, "").replace(/-PERP$/, "");

export interface Quote { price: bigint; sources: string[]; raw: Record<string, number> }

/** Fetch every source, drop failures, and return the median, or null below MIN_SOURCES. */
export async function quote(sym: string, fetcher: typeof fetch = fetch, timeoutMs = 4_000): Promise<Quote | null> {
  const raw: Record<string, number> = {};
  await Promise.all(SOURCES.map(async (s) => {
    try {
      const r = await fetcher(s.url(sym), { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) return;
      const p = s.parse(await r.json());
      if (Number.isFinite(p) && p > 0) raw[s.name] = p;
    } catch { /* source down: skipped */ }
  }));
  const names = Object.keys(raw);
  if (names.length < MIN_SOURCES) return null;
  return { price: toFixed9(median(Object.values(raw))!), sources: names, raw };
}
