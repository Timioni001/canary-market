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

/** A feed the key may not read is retried after this long, in case the plan changed. */
export const RECHECK_MS = 30 * 60_000;

/**
 * One Hermes request per CHUNK feeds, in parallel. A key's plan may not cover
 * every feed, and Hermes then refuses the whole request with 403. That chunk
 * is retried one feed per request, and feeds still refused are skipped (kept
 * in `denied`) until RECHECK_MS passes. A catalog of up to 45 coins keeps a
 * probe under the 50 subrequests a Worker may make on the free plan.
 */
export async function fetchQuotes(
  catalog: CatalogEntry[],
  apiKey: string,
  fetchFn: typeof fetch,
  denied: Map<string, number> = new Map(),
  now: number = Date.now(),
): Promise<Record<string, Quote>> {
  const byId = new Map(catalog.map((c) => [c.id.toLowerCase(), c.s]));
  const wanted = catalog.map((c) => c.id.toLowerCase()).filter((id) => now - (denied.get(id) ?? -Infinity) >= RECHECK_MS);
  const get = (ids: string[]) =>
    fetchFn(`${HERMES_URL}/v2/updates/price/latest?${ids.map((id) => `ids[]=${id}`).join("&")}&parsed=true&encoding=base64&ignore_invalid_price_ids=true`, {
      headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
    });
  const parse = async (r: Response) => ((await r.json()) as { parsed?: Parsed[] | null }).parsed ?? [];
  const chunks: string[][] = [];
  for (let i = 0; i < wanted.length; i += CHUNK) chunks.push(wanted.slice(i, i + CHUNK));
  const results = await Promise.allSettled(chunks.map(async (ids) => {
    const r = await get(ids);
    if (r.ok) {
      for (const id of ids) denied.delete(id);
      return parse(r);
    }
    if (r.status !== 403) throw new Error(`hermes HTTP ${r.status}`);
    const one = await Promise.all(ids.map(async (id) => {
      const x = await get([id]);
      if (x.ok) {
        denied.delete(id);
        return parse(x);
      }
      if (x.status === 403) denied.set(id, now);
      return [];
    }));
    return one.flat();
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
  if (chunks.length > 0 && failed === chunks.length) throw new Error("every Hermes request failed");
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
