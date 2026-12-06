/**
 * Canary Markets keeper.
 *
 *   npm run keeper            # RPC_URL, KEYPAIR, KEEPER_PORT (default 9464)
 *
 * Every loop: refresh chain state, plan work, queue it by priority, and run
 * what the per-kind concurrency allows. GET /health returns JSON status;
 * GET /metrics returns Prometheus text.
 */
import { createServer } from "node:http";
import { connect } from "../client/programs.ts";
import * as pda from "../client/pda.ts";
import { Scheduler } from "./scheduler.ts";
import { plan } from "./plan.ts";
import { Actions, loadWorld, snapshot, type World } from "./chain.ts";

const LOOP_MS = Number(process.env.KEEPER_LOOP_MS ?? 1_500);
const WORLD_MS = Number(process.env.KEEPER_WORLD_MS ?? 6_000);
const PORT = Number(process.env.KEEPER_PORT ?? 9_464);

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

async function main() {
  const p = connect();
  const me = p.provider.wallet.publicKey;
  const keeper = await p.connection.getAccountInfo(pda.keeperPda(pda.registryPda(), me));
  if (!keeper) log("warning: this wallet is not a registered keeper; crank wrappers will fail until `register` is called", { wallet: me.toBase58() });

  let world: World = await loadWorld(p);
  let worldAt = Date.now();
  let lastLoop = Date.now();
  let loopErrors = 0;
  const actions = new Actions(p, () => world);
  const sched = new Scheduler();

  createServer((req, res) => {
    if (req.url === "/metrics") {
      res.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
      res.end(sched.prometheus() + `canary_keeper_loop_errors ${loopErrors}\n`);
      return;
    }
    if (req.url === "/health") {
      const stale = Date.now() - lastLoop > LOOP_MS * 10;
      res.writeHead(stale ? 503 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: !stale, wallet: me.toBase58(), lastLoop, queue: sched.depth, kinds: Object.fromEntries(sched.metrics) }));
      return;
    }
    res.writeHead(404).end();
  }).listen(PORT, () => log("keeper listening", { port: PORT, wallet: me.toBase58() }));

  for (;;) {
    const started = Date.now();
    try {
      if (started - worldAt > WORLD_MS) {
        world = await loadWorld(p);
        worldAt = started;
      }
      const snap = await snapshot(p, world);
      for (const t of plan(snap)) {
        sched.push({
          kind: t.kind,
          key: t.key,
          run: async () => {
            const sig = await actions.run(t);
            log("task ok", { kind: t.kind, target: t.target, action: t.action, sig });
          },
        });
      }
      for (const run of sched.tick()) run.catch((e) => log("task error", { error: String(e) }));
      lastLoop = Date.now();
    } catch (e) {
      loopErrors++;
      log("loop error", { error: String(e) });
    }
    await new Promise((r) => setTimeout(r, Math.max(0, LOOP_MS - (Date.now() - started))));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
