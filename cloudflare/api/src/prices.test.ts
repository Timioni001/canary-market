import { test } from "node:test";
import assert from "node:assert/strict";
import { CHUNK, HERMES_URL, RECHECK_MS, TTL_MS, createQuoteCache, fetchQuotes, type CatalogEntry } from "./prices.ts";

const entry = (i: number): CatalogEntry => ({ s: `C${i}`, n: `Coin ${i}`, id: i.toString(16).padStart(64, "0") });

/** A Hermes stub that answers every requested id with price i * 1.5 (expo -8). */
function hermes(calls: string[], opts: { failFirst?: boolean; status?: number } = {}) {
  return (async (url: string, init: RequestInit) => {
    calls.push(url);
    assert.equal((init.headers as Record<string, string>).authorization, "Bearer key");
    if (opts.status) return new Response("unauthorized", { status: opts.status });
    if (opts.failFirst && calls.length === 1) return new Response("busy", { status: 503 });
    const ids = new URL(url).searchParams.getAll("ids[]");
    return Response.json({
      binary: { encoding: "base64", data: [] },
      parsed: ids.map((id) => ({ id, price: { price: String(parseInt(id, 16) * 150_000_000), conf: "1000000", expo: -8, publish_time: 1_800_000_000 }, ema_price: {}, metadata: {} })),
    });
  }) as typeof fetch;
}

test("asks Hermes in chunks with the key and maps feed ids to symbols", async () => {
  const catalog = Array.from({ length: CHUNK + 5 }, (_, i) => entry(i + 1));
  const calls: string[] = [];
  const q = await fetchQuotes(catalog, "key", hermes(calls));
  assert.equal(calls.length, 2);
  assert.ok(calls[0].startsWith(`${HERMES_URL}/v2/updates/price/latest?ids[]=`));
  assert.ok(calls[0].includes("&parsed=true"));
  assert.equal(Object.keys(q).length, CHUNK + 5);
  assert.deepEqual(q.C2, [3, 0.01, 1_800_000_000]);
});

test("a failed chunk drops only its feeds; all failing is an error", async () => {
  const catalog = Array.from({ length: CHUNK + 5 }, (_, i) => entry(i + 1));
  const q = await fetchQuotes(catalog, "key", hermes([], { failFirst: true }));
  assert.equal(Object.keys(q).length, 5);
  await assert.rejects(fetchQuotes(catalog, "key", hermes([], { status: 401 })));
});

test("the cache shares one request and refreshes after the TTL", async () => {
  let now = 1_000_000;
  let loads = 0;
  const cache = createQuoteCache(() => now);
  const load = async () => { loads++; return { SOL: [62, 0.01, 1] as [number, number, number] }; };
  const [a, b] = await Promise.all([cache(load), cache(load)]);
  assert.equal(loads, 1);
  assert.equal(a, b);
  now += TTL_MS - 1;
  await cache(load);
  assert.equal(loads, 1);
  now += 2;
  await cache(load);
  assert.equal(loads, 2);
});

test("feeds outside the key's plan are found, skipped, then re-checked later", async () => {
  const catalog = Array.from({ length: 6 }, (_, i) => entry(i + 1));
  const blocked = new Set([catalog[1].id, catalog[4].id]);
  const calls: string[][] = [];
  const stub = (async (url: string) => {
    const ids = new URL(url).searchParams.getAll("ids[]");
    calls.push(ids);
    const bad = ids.find((id) => blocked.has(id));
    if (bad) return new Response(`Not entitled: feed ${bad}`, { status: 403 });
    return Response.json({ parsed: ids.map((id) => ({ id, price: { price: "100000000", conf: "0", expo: -8, publish_time: 1 } })) });
  }) as typeof fetch;
  const denied = new Map<string, number>();
  const first = await fetchQuotes(catalog, "key", stub, denied, 1_000);
  assert.deepEqual(Object.keys(first).sort(), ["C1", "C3", "C4", "C6"]);
  assert.equal(calls.length, 1 + 6); // the refused batch, then one request per feed
  assert.deepEqual([...denied.keys()].sort(), [...blocked].sort());

  calls.length = 0;
  const second = await fetchQuotes(catalog, "key", stub, denied, 2_000);
  assert.equal(Object.keys(second).length, 4);
  assert.equal(calls.length, 1); // steady state: one request without the refused feeds
  assert.equal(calls[0].length, 4);

  calls.length = 0;
  blocked.clear(); // the plan was upgraded
  const later = await fetchQuotes(catalog, "key", stub, denied, 1_000 + RECHECK_MS);
  assert.equal(Object.keys(later).length, 6);
  assert.equal(denied.size, 0);
});
