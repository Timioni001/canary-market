import { test } from "node:test";
import assert from "node:assert/strict";
import { Scheduler, type TaskKind } from "./scheduler.ts";

function clock() {
  let t = 0;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

test("liquidations and risk updates run first", async () => {
  const c = clock();
  const s = new Scheduler({ now: c.now, concurrency: { liquidate: 1, risk: 1, settle: 1, funding: 1 } });
  const order: string[] = [];
  const t = (kind: TaskKind, key: string) => ({ kind, key, run: async () => void order.push(key) });
  s.push(t("settle", "s1"));
  s.push(t("funding", "f1"));
  s.push(t("risk", "r1"));
  s.push(t("liquidate", "l1"));
  await Promise.all(s.tick());
  assert.deepEqual(order, ["l1", "r1", "f1", "s1"]);
});

test("per-kind concurrency and dedupe", async () => {
  const c = clock();
  const s = new Scheduler({ now: c.now, concurrency: { liquidate: 2 } });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  for (let i = 0; i < 5; i++) s.push({ kind: "liquidate", key: `l${i}`, run: () => gate });
  assert.equal(s.push({ kind: "liquidate", key: "l0", run: async () => {} }), false, "dedupe");
  const started = s.tick();
  assert.equal(started.length, 2);
  assert.equal(s.metrics.get("liquidate")!.running, 2);
  release();
  await Promise.all(started);
  assert.equal(s.tick().length, 2);
});

test("retries with exponential backoff, gives up after max attempts", async () => {
  const c = clock();
  const s = new Scheduler({ now: c.now, random: () => 1, baseBackoffMs: 100, maxAttempts: 3 });
  let calls = 0;
  s.push({ kind: "risk", key: "r", run: async () => { calls++; throw new Error("blockhash not found"); } });
  await Promise.all(s.tick());
  assert.equal(s.tick().length, 0, "not ready before backoff");
  c.advance(100);
  await Promise.all(s.tick());
  c.advance(200);
  await Promise.all(s.tick());
  c.advance(10_000);
  assert.equal(s.tick().length, 0);
  assert.equal(calls, 3);
  const m = s.metrics.get("risk")!;
  assert.equal(m.retries, 2);
  assert.equal(m.failed, 1);
  assert.match(s.prometheus(), /canary_keeper_tasks_failed\{kind="risk"\} 1/);
});

test("permanent program errors are not retried", async () => {
  const s = new Scheduler({ now: () => 0 });
  s.push({ kind: "settle", key: "p", run: async () => { throw new Error("Error Code: AlreadySettled"); } });
  await Promise.all(s.tick());
  assert.equal(s.depth, 0);
  assert.equal(s.metrics.get("settle")!.failed, 1);
});
