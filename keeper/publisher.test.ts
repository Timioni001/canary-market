import { test } from "node:test";
import assert from "node:assert/strict";
import { median, toFixed9, quote, symbolOf, SOURCES } from "./publisher.ts";

test("median of prices", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([NaN, 0, -1, 5]), 5);
  assert.equal(median([]), null);
});

test("9-decimal conversion is exact", () => {
  assert.equal(toFixed9(142.37), 142_370_000_000n);
  assert.equal(toFixed9(0.000123456), 123_456n);
  assert.equal(symbolOf("SOL-PERP\0\0"), "SOL");
});

const replies: Record<string, unknown> = {
  coinbase: { price: "142.10" },
  kraken: { error: [], result: { SOLUSD: { c: ["142.30", "1.0"] } } },
  bitstamp: { last: "142.20" },
  gemini: { last: "999" },
};

function fake(map: Record<string, unknown>, fail: string[] = []): typeof fetch {
  return (async (url: string) => {
    const s = SOURCES.find((x) => url === x.url("SOL"))!;
    if (fail.includes(s.name)) throw new Error("down");
    return new Response(JSON.stringify(map[s.name]));
  }) as unknown as typeof fetch;
}

test("quote takes the median and survives one bad source", async () => {
  const q = await quote("SOL", fake(replies));
  assert.ok(q);
  assert.deepEqual(q.sources.sort(), ["bitstamp", "coinbase", "gemini", "kraken"]);
  assert.equal(q.price, toFixed9(142.25)); // middle of 142.2 and 142.3; the outlier does not move it
});

test("quote needs two sources", async () => {
  assert.equal(await quote("SOL", fake(replies, ["coinbase", "kraken", "bitstamp"])), null);
  const q = await quote("SOL", fake(replies, ["coinbase", "gemini"]));
  assert.equal(q?.price, toFixed9(142.25));
});

test("kraken errors and BTC naming", () => {
  const k = SOURCES.find((s) => s.name === "kraken")!;
  assert.ok(Number.isNaN(k.parse({ error: ["EQuery:Unknown asset pair"] })));
  assert.match(k.url("BTC"), /pair=XBTUSD/);
});
