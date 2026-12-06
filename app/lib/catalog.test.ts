import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PYTH_FEEDS } from "./pyth.ts";
import { baseOf, matches, perpSymbol, type CatalogEntry } from "./catalog.ts";

const catalog = JSON.parse(readFileSync(new URL("../public/markets.json", import.meta.url), "utf8")) as CatalogEntry[];

test("the catalog lists every devnet feed with the same feed id", () => {
  for (const [symbol, f] of Object.entries(PYTH_FEEDS)) {
    const e = catalog.find((c) => perpSymbol(c.s) === symbol);
    assert.ok(e, symbol);
    assert.equal(e.id, f.feedId, symbol);
  }
});

test("symbols are unique, ids are feed ids, and no stablecoin is listed", () => {
  assert.equal(new Set(catalog.map((c) => c.s)).size, catalog.length);
  for (const c of catalog) assert.match(c.id, /^[0-9a-f]{64}$/, c.s);
  for (const s of ["USDC", "USDT", "DAI", "PYUSD", "EURC"]) assert.ok(!catalog.some((c) => c.s === s), s);
  assert.deepEqual(catalog.slice(0, 4).map((c) => c.s), ["SOL", "BTC", "ETH", "JUP"]);
});

test("search matches ticker or name, ignoring case", () => {
  const m = { symbol: "BONK-PERP", name: "Bonk" };
  assert.ok(matches(m, "bon"));
  assert.ok(matches(m, " BONK "));
  assert.ok(matches(m, ""));
  assert.ok(!matches(m, "doge"));
  assert.equal(baseOf("JITOSOL-PERP"), "JITOSOL");
});
