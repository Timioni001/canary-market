import { test } from "node:test";
import assert from "node:assert/strict";
import { MemStore, upsertSql, selectSql } from "./store.ts";

test("upsert SQL: event tables insert once, state tables update", () => {
  const fill = upsertSql({ table: "fills", values: { sig: "s", ix: 0, price: "1" } });
  assert.match(fill.text, /on conflict \(sig, ix\) do nothing$/);
  const pool = upsertSql({ table: "canary_pools", values: { pool: "P", status: "settled", outcome: 1 } });
  assert.match(pool.text, /on conflict \(pool\) do update set status = excluded.status, outcome = excluded.outcome$/);
  const ev = upsertSql({ table: "events", values: { sig: "s", ix: 0, data: { a: 1 } } });
  assert.equal(ev.values[2], '{"a":1}');
  assert.throws(() => upsertSql({ table: "fills; --", values: {} }), /bad identifier/);
  const q = selectSql({ table: "fills", where: { market: "M" }, orderBy: "slot", limit: 5_000 });
  assert.equal(q.text, "select * from fills where market = $1 order by slot desc limit 1000");
});

test("memory store merges state rows and keeps events unique", async () => {
  const s = new MemStore(3);
  await s.write([{ table: "canary_pools", values: { pool: "P", status: "open", threshold_bps: 500 } }]);
  await s.write([{ table: "canary_pools", values: { pool: "P", status: "settled" } }]);
  assert.deepEqual(await s.query({ table: "canary_pools" }), [{ pool: "P", status: "settled", threshold_bps: 500 }]);
  for (let i = 0; i < 5; i++) await s.write([{ table: "fills", values: { sig: "s", ix: i, slot: i } }]);
  await s.write([{ table: "fills", values: { sig: "s", ix: 4, slot: 99 } }]);
  const f = await s.query({ table: "fills", orderBy: "slot" });
  assert.deepEqual(f.map((r) => r.slot), [4, 3, 2], "capped, newest first, duplicate ignored");
});
