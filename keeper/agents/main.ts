/**
 * Agent traders that keep the devnet markets alive.
 *
 *   npm run agents            # RPC_URL, AGENTS_DIR (default .agents)
 *
 * AGENTS_DIR holds one keypair file per agent, named <role>-<n>.json, as
 * written by `scripts/setup.ts`. Roles: mm, momentum, canary-mm, informed,
 * hedger. Every agent acts on its own timer with jitter.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { connect } from "../../client/programs.ts";
import { Trader, fpToNum } from "../../client/trade.ts";
import { ammFor } from "../../client/amm.ts";
import { decodeBook } from "../../client/decode.ts";
import { loadWorld, slotViews, type World } from "../chain.ts";
import { mmQuotes, momentum, realizedVol, fairBreachOdds, canaryTrade, informedSignal } from "./strategies.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Role = "mm" | "momentum" | "canary-mm" | "informed" | "hedger";
export const EVERY: Record<Role, number> = { mm: 4_000, momentum: 9_000, "canary-mm": 7_000, informed: 5_000, hedger: 30_000 };

const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

export interface Agent { role: Role; name: string; trader: Trader; next: number; hedged: Set<string> }

async function main() {
  const base = connect();
  const dir = process.env.AGENTS_DIR ?? ".agents";
  const agents: Agent[] = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => {
    const role = f.replace(/-\d+\.json$/, "") as Role;
    if (!(role in EVERY)) throw new Error(`unknown agent role in ${f}`);
    const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(dir, f), "utf8"))));
    return { role, name: f.replace(".json", ""), trader: new Trader(base, kp), next: 0, hedged: new Set() };
  });
  log("agents loaded", { n: agents.length, roles: agents.map((a) => a.name) });

  let world: World = await loadWorld(base);
  const marks = new Map<string, number[]>();

  for (;;) {
    try {
      world = await loadWorld(base);
      for (const m of world.markets) {
        const h = marks.get(m.publicKey.toBase58()) ?? [];
        h.push(fpToNum(m.account.mark));
        marks.set(m.publicKey.toBase58(), h.slice(-200));
      }
    } catch (e) {
      log("world refresh failed", { error: String(e) });
    }
    const now = Date.now();
    await Promise.all(agents.filter((a) => a.next <= now).map(async (a) => {
      a.next = now + EVERY[a.role] * (0.7 + Math.random() * 0.6);
      try {
        await act(a, world, marks);
      } catch (e) {
        log("agent error", { agent: a.name, error: String(e).slice(0, 300) });
      }
    }));
    await new Promise((r) => setTimeout(r, 1_000));
  }
}

function riskOf(w: World, market: any) {
  return w.risks.find((r) => r.publicKey.equals(market.account.riskMarket))?.account;
}

function feedOf(w: World, market: any) {
  return w.feeds.get(market.account.feed.toBase58())?.feed;
}

/** Open canary pools on this market's feed, with their grid cell. */
function canaries(w: World, market: any) {
  const r = riskOf(w, market);
  if (!r) return [];
  const out: { pool: any; i: number; j: number; threshold: number; horizon: number; price: number }[] = [];
  for (let i = 0; i < r.nThresholds; i++) for (let j = 0; j < r.nHorizons; j++) {
    const pool = w.pools.find((p) => p.publicKey.equals(r.pools[i][j]) && p.account.status === 0);
    if (pool) out.push({ pool, i, j, threshold: r.thresholdsBps[i], horizon: r.horizonsSecs[j], price: ammFor(pool.account).priceYes(pool.account) });
  }
  return out;
}

export async function act(a: Agent, w: World, marks: Map<string, number[]>) {
  const t = a.trader;
  const mine = w.margins.find((m) => m.publicKey.equals(t.margin));
  for (const market of w.markets) {
    const mark = fpToNum(market.account.mark);
    const risk = riskOf(w, market);
    if (!risk || mark <= 0) continue;
    const slot = mine ? slotViews(mine.account).find((s) => s.market === market.account.index) : undefined;
    const inventory = slot ? Number(slot.base) / 1e12 : 0;

    switch (a.role) {
      case "mm": {
        // Cancel own resting orders, then requote around the mark.
        const info = await t.programs.connection.getAccountInfo(market.account.book);
        const book = info ? decodeBook(info.data as Buffer) : null;
        const ixs = [];
        for (const [side, orders] of [[0, book?.bids ?? []], [1, book?.asks ?? []]] as const) {
          for (const o of orders) if (o.owner.equals(t.margin)) ixs.push(await t.cancel(market, side, o.id));
        }
        for (const q of mmQuotes({ mid: mark, spreadBps: 10, stepBps: 8, levels: 3, size: 5, inventory, maxInventory: 100, riskState: risk.state })) {
          ixs.push(await t.order(market, { side: q.side, type: 2, price: q.price, size: q.size }));
        }
        // Stay within the transaction size limit: cancel and requote in chunks.
        for (let k = 0; k < ixs.length; k += 4) await t.send(ixs.slice(k, k + 4), 1_000_000);
        break;
      }
      case "momentum": {
        const sig = momentum(marks.get(market.publicKey.toBase58()) ?? []);
        if (sig === 0 || risk.reduceOnly === 1) break;
        if ((sig > 0 && inventory > 20) || (sig < 0 && inventory < -20)) break;
        const px = sig > 0 ? mark * 1.01 : mark * 0.99;
        await t.send([await t.order(market, { side: sig > 0 ? 0 : 1, type: 3, price: px, size: 2 })]);
        log("momentum", { agent: a.name, side: sig, mark });
        break;
      }
      case "canary-mm": {
        const f = feedOf(w, market);
        const refs = (f?.observations ?? []).map((o) => Number(o.reference));
        const devs = (f?.observations ?? []).map((o) => (Number(o.trading) - Number(o.reference)) / Math.max(1, Number(o.reference)));
        // Vol of feed-vs-reference deviation, floored by price vol / 4.
        const sigma = Math.max(realizedVol(devs.map((d) => 1 + d), 2), realizedVol(refs, 2) / 4, 1e-5);
        const nowBps = (devs[devs.length - 1] ?? 0) * 10_000;
        for (const c of canaries(w, market)) {
          const fair = fairBreachOdds(c.threshold, c.horizon, sigma, nowBps);
          const shares = canaryTrade(c.price, fair, 0.03, 20);
          if (shares > 0) await t.send(await t.buyCanary(c.pool, 0, 20_000_000n, 20_000_000n));
          else if (shares < 0) await t.send(await t.buyCanary(c.pool, 1, 20_000_000n, 20_000_000n));
          if (shares !== 0) log("canary-mm", { agent: a.name, threshold: c.threshold, horizon: c.horizon, pool: c.price, fair });
        }
        break;
      }
      case "informed": {
        const f = feedOf(w, market);
        const devs = (f?.observations ?? []).map((o) => o.deviationBps);
        const cs = canaries(w, market);
        const th = informedSignal(devs, [...new Set(cs.map((c) => c.threshold))].sort((x, y) => x - y));
        if (th === null) break;
        // Shortest horizon at that threshold.
        const c = cs.filter((x) => x.threshold === th).sort((x, y) => x.horizon - y.horizon)[0];
        if (!c || c.price > 0.9) break;
        await t.send(await t.buyCanary(c.pool, 0, 50_000_000n, 50_000_000n));
        log("informed", { agent: a.name, threshold: th, horizon: c.horizon, price: c.price });
        break;
      }
      case "hedger": {
        // Hold a leveraged position and keep it hedged once per horizon.
        if (Math.abs(inventory) < 1 && risk.reduceOnly === 0) {
          await t.send([await t.order(market, { side: 0, type: 3, price: mark * 1.01, size: 10 })]);
          break;
        }
        const cs = canaries(w, market);
        const horizon = Math.min(...cs.map((c) => c.horizon));
        const legs = cs.filter((c) => c.horizon === horizon).sort((x, y) => x.threshold - y.threshold);
        const key = legs.map((l) => l.pool.publicKey.toBase58()).join();
        if (!legs.length || a.hedged.has(key) || !mine) break;
        const notional = Math.abs(inventory) * mark;
        const equity = fpToNum(mine.account.collateral) + (slot ? inventory * mark - Number(slot.quote) / 1e12 : 0);
        const { ixs, plan } = await t.hedge(market, legs.map((l) => l.pool), legs.map((l) => l.price), { equity, notional });
        await t.send(ixs, 1_200_000);
        a.hedged.add(key);
        log("hedged", { agent: a.name, cost: plan.cost, worstLoss: plan.worstLoss });
        break;
      }
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
