import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { SqlStore, sqliteSchema, bind } from "./sqlstore.ts";
import { cachedBlockhash, pollingConfirm } from "./rpc.ts";

const schema = readFileSync(new URL("../../../indexer/schema.sql", import.meta.url), "utf8");

/** Durable Object SQL API shape on top of node:sqlite. */
function sql() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(q: string, ...b: unknown[]) {
      const st = db.prepare(q);
      const rows = /^\s*select/i.test(q) ? (st.all(...(b as never[])) as Record<string, unknown>[]) : (st.run(...(b as never[])), []);
      return { toArray: () => rows };
    },
  };
}

test("schema converts to SQLite with big integers kept as text", () => {
  const { ddl, booleans, json } = sqliteSchema(schema);
  assert.ok(!/\b(numeric|jsonb|timestamptz|boolean)\b/.test(ddl));
  assert.ok(booleans.has("unhealthy_at_reference") && json.has("cells") && json.has("data"));
  assert.equal(bind(true), 1);
  assert.equal(bind(new Date(0)), "1970-01-01T00:00:00.000Z");
});

test("store writes, upserts and queries rows like Postgres", async () => {
  const s = new SqlStore(sql(), schema);
  await s.init();
  const big = "170141183460469231731687303715884105727"; // i128 max: must survive
  await s.write([
    { table: "limit_changes", values: { sig: "a", ix: 0, slot: 10, ts: new Date(), risk_market: "R", field: "max_leverage", old_value: big, new_value: "1", state: 1 } },
    { table: "limit_changes", values: { sig: "b", ix: 0, slot: 12, ts: null, risk_market: "R", field: "state", old_value: "0", new_value: "2", state: 2 } },
    { table: "risk_surface_snapshots", values: { risk_market: "R", slot: 12, cells: [[{ pool: "p" }]], state: 2 } },
    { table: "liquidation_receipts", values: { sig: "c", ix: 0, slot: 13, account: "A", owner: "O", market: "M", unhealthy_at_trading: true, unhealthy_at_reference: false } },
  ]);
  await s.write([{ table: "risk_surface_snapshots", values: { risk_market: "R", slot: 12, state: 3 } }]);
  const rows = await s.query({ table: "limit_changes", where: { risk_market: "R" }, orderBy: "slot", limit: 10 });
  assert.deepEqual(rows.map((r) => r.sig), ["b", "a"]);
  assert.equal(rows[1].old_value, big);
  const [snap] = await s.query({ table: "risk_surface_snapshots", where: { risk_market: "R" } });
  assert.equal(snap.state, 3);
  assert.deepEqual(snap.cells, [[{ pool: "p" }]]);
  const [rcpt] = await s.query({ table: "liquidation_receipts", where: { owner: "O" } });
  assert.equal(rcpt.unhealthy_at_trading, true);
  assert.equal(rcpt.unhealthy_at_reference, false);
});

test("confirmation polls signature status and reports errors", async () => {
  let calls = 0;
  const c = {
    getSignatureStatuses: async () => ({ value: [++calls < 3 ? null : { slot: 5, err: null, confirmationStatus: "confirmed" }] }),
    getBlockHeight: async () => 0,
  };
  const r = await pollingConfirm(c as never, 1)({ signature: "s", blockhash: "h", lastValidBlockHeight: 100 });
  assert.deepEqual(r.value, { err: null });
  assert.equal(calls, 3);
  const bad = { getSignatureStatuses: async () => ({ value: [{ slot: 1, err: { InstructionError: [0, "x"] } }] }), getBlockHeight: async () => 0 };
  assert.deepEqual((await pollingConfirm(bad as never, 1)("s")).value.err, { InstructionError: [0, "x"] });
});

test("blockhash is shared until it ages out", async () => {
  let n = 0;
  const c = { getLatestBlockhash: async () => ({ blockhash: `h${++n}`, lastValidBlockHeight: n }) };
  const get = cachedBlockhash(c as never, 50);
  assert.equal((await get()).blockhash, "h1");
  assert.equal((await get()).blockhash, "h1");
  await new Promise((r) => setTimeout(r, 60));
  assert.equal((await get()).blockhash, "h2");
});
