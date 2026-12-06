/**
 * Canary Markets keeper.
 *
 *   npm run keeper            # RPC_URL, KEYPAIR, KEEPER_PORT (default 9464)
 *
 * Every loop: refresh chain state, plan work, queue it by priority, and run
 * what the per-kind concurrency allows. GET /health returns JSON status;
 * GET /metrics returns Prometheus text.
 *
 * With KEEPER_ROLL_GRID=1 and COLLATERAL_MINT set, the keeper also keeps
 * every risk market's canary grid full, creating the next pool for each
 * cell as the current one expires (this wallet funds the pool liquidity).
 */
import { createServer } from "node:http";
import { PublicKey } from "@solana/web3.js";
import { connect, loadKeypair } from "../client/programs.ts";
import { Trader } from "../client/trade.ts";
import { ensureGrid } from "../scripts/lib/grid.ts";
import * as pda from "../client/pda.ts";
import { Scheduler } from "./scheduler.ts";
import { plan } from "./plan.ts";
import { Actions, loadWorld, snapshot, type World } from "./chain.ts";

const LOOP_MS = Number(process.env.KEEPER_LOOP_MS ?? 1_500);
const WORLD_MS = Number(process.env.KEEPER_WORLD_MS ?? 6_000);
const PORT = Number(process.env.KEEPER_PORT ?? 9_464);
const ROLL_MS = 30_000;

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }, (_, v) => (typeof v === "bigint" ? v.toString() : v)));

async function main() {
  const wallet = loadKeypair();
  const p = connect(wallet);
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
      // Public, read-only: the app's Status page reads it from the browser.
      res.writeHead(stale ? 503 : 200, { "content-type": "application/json", "access-control-allow-origin": "*" });
      res.end(JSON.stringify({ ok: !stale, wallet: me.toBase58(), lastLoop, queue: sched.depth, kinds: Object.fromEntries(sched.metrics) }));
      return;
    }
    res.writeHead(404).end();
  }).listen(PORT, () => log("keeper listening", { port: PORT, wallet: me.toBase58() }));

  const roll = process.env.KEEPER_ROLL_GRID === "1" && process.env.COLLATERAL_MINT
    ? { trader: new Trader(p, wallet), mint: new PublicKey(process.env.COLLATERAL_MINT), at: 0, busy: false }
    : null;

  for (;;) {
    const started = Date.now();
    if (roll && !roll.busy && started - roll.at > ROLL_MS) {
      roll.busy = true;
      roll.at = started;
      Promise.all(world.risks.map((r) => ensureGrid(roll.trader, r.publicKey, roll.mint, undefined, (m) => log("grid", { detail: m }))))
        .catch((e) => log("grid roll failed", { error: String(e) }))
        .finally(() => (roll.busy = false));
    }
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
