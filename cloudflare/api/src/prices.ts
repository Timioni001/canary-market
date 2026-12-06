// Latest Pyth prices for every market in the catalog, from Hermes.
//
// Hermes needs a Pyth API key since August 26, 2026 (sent as a Bearer token),
// and the key must never reach the browser, so the app reads prices here.
// API: GET /v2/updates/price/latest?ids[]=...&parsed=true, as used by the
// official @pythnetwork/hermes-client.

export interface CatalogEntry {
  /** Base symbol, for example "SOL". */
  s: string;
  /** Display name. */
  n: string;
  /** Pyth feed id, hex without 0x. */
  id: string;
}

/** price, confidence, publish time (unix seconds) */
export type Quote = [number, number, number];

export const HERMES_URL = "https://hermes.pyth.network";
/** Feed ids per Hermes request, so each URL stays well under common limits. */
export const CHUNK = 100;
/** Each Worker instance asks Hermes at most this often. */
export const TTL_MS = 2_000;

interface RpcPrice { price: string; conf: string; expo: number; publish_time: number }
interface Parsed { id: string; price: RpcPrice }

const num = (v: string, expo: number) => Number((Number(v) * 10 ** expo).toPrecision(8));

/** One Hermes request per CHUNK feeds, in parallel. A failed chunk only drops its own feeds. */
export async function fetchQuotes(catalog: CatalogEntry[], apiKey: string, fetchFn: typeof fetch): Promise<Record<string, Quote>> {
  const byId = new Map(catalog.map((c) => [c.id.toLowerCase(), c.s]));
  const chunks: CatalogEntry[][] = [];
  for (let i = 0; i < catalog.length; i += CHUNK) chunks.push(catalog.slice(i, i + CHUNK));
  const results = await Promise.allSettled(chunks.map(async (chunk) => {
    const q = chunk.map((c) => `ids[]=${c.id}`).join("&");
    const r = await fetchFn(`${HERMES_URL}/v2/updates/price/latest?${q}&parsed=true&encoding=base64&ignore_invalid_price_ids=true`, {
      headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
    });
    if (!r.ok) throw new Error(`hermes HTTP ${r.status}`);
    return ((await r.json()) as { parsed?: Parsed[] | null }).parsed ?? [];
  }));
  const out: Record<string, Quote> = {};
  let failed = 0;
  for (const res of results) {
    if (res.status === "rejected") { failed++; console.error("prices chunk failed", String(res.reason)); continue; }
    for (const p of res.value) {
      const symbol = byId.get(p.id.replace(/^0x/, "").toLowerCase());
      if (!symbol || !p.price) continue;
      const price = num(p.price.price, p.price.expo);
      if (price > 0) out[symbol] = [price, num(p.price.conf, p.price.expo), p.price.publish_time];
    }
  }
  if (failed === chunks.length) throw new Error("every Hermes request failed");
  return out;
}

/** Caches the last answer for TTL_MS and shares one request between concurrent callers. */
export function createQuoteCache(now: () => number = Date.now) {
  let last: { at: number; body: { t: number; prices: Record<string, Quote> } } | null = null;
  let pending: Promise<{ t: number; prices: Record<string, Quote> }> | null = null;
  return async (load: () => Promise<Record<string, Quote>>) => {
    if (last && now() - last.at < TTL_MS) return last.body;
    pending ??= load()
      .then((prices) => {
        const body = { t: Math.floor(now() / 1000), prices };
        last = { at: now(), body };
        return body;
      })
      .finally(() => { pending = null; });
    return pending;
  };
}
