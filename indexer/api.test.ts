import { test } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { startApi, toQuery } from "./api.ts";
import { MemStore } from "./store.ts";

test("routes map to filtered queries", () => {
  assert.deepEqual(toQuery(new URL("http://x/fills?market=M&limit=5&bogus=1")), { table: "fills", where: { market: "M" }, orderBy: "slot", limit: 5 });
  assert.equal(toQuery(new URL("http://x/nope")), null);
});

test("REST, webhook auth and WebSocket stream", async () => {
  const store = new MemStore();
  await store.write([{ table: "fills", values: { sig: "a", ix: 0, slot: 1, market: "M", price: "10" } }]);
  let hooked = 0;
  const { server, broadcast } = startApi(0, {
    store,
    live: () => ({ markets: [{ symbol: "SOL-PERP" }] }),
    health: () => ({ ok: true }),
    onWebhook: async (b) => (hooked = (b as unknown[]).length),
    webhookSecret: "s3cret",
  });
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    assert.deepEqual(await (await fetch(`${base}/fills?market=M`)).json(), [{ sig: "a", ix: 0, slot: 1, market: "M", price: "10" }]);
    assert.equal((await fetch(`${base}/nope`)).status, 404);
    assert.equal((await fetch(`${base}/webhook`, { method: "POST", body: "[]" })).status, 401);
    const ok = await fetch(`${base}/webhook`, { method: "POST", body: "[1,2]", headers: { authorization: "s3cret" } });
    assert.equal(ok.status, 200);
    assert.equal(hooked, 2);

    const ws = new WebSocket(`ws://127.0.0.1:${port}/stream`);
    const msgs: unknown[] = [];
    await new Promise<void>((resolve) => {
      ws.on("message", (m) => {
        msgs.push(JSON.parse(String(m)));
        if (msgs.length === 1) broadcast({ type: "row", table: "fills" });
        if (msgs.length === 2) resolve();
      });
    });
    ws.close();
    assert.deepEqual(msgs, [{ type: "live", markets: [{ symbol: "SOL-PERP" }] }, { type: "row", table: "fills" }]);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("receipt, solvency and clearing routes", async () => {
  const { toQuery } = await import("./api.ts");
  assert.deepEqual(toQuery(new URL("http://x/receipts?owner=O&sig=S")), { table: "liquidation_receipts", where: { owner: "O", sig: "S" }, orderBy: "slot", limit: 100 });
  assert.equal(toQuery(new URL("http://x/solvency/roots"))?.table, "solvency_roots");
  assert.deepEqual(toQuery(new URL("http://x/clearing?name=DesertExited"))?.where, { name: "DesertExited" });
});
