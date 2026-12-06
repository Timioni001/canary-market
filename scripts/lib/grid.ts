/**
 * Canary grid maintenance: keep one live pool per (threshold, horizon) cell
 * of a market's risk surface. When a cell's pool nears the end of its
 * window, open the next window on the aggregator, create the pool and
 * register it with the risk controller (which accepts the replacement only
 * once the old pool stops counting).
 */
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { BN } from "../../client/anchor.ts";
import type { Trader } from "../../client/trade.ts";
import * as pda from "../../client/pda.ts";
import { decodeFeed } from "../../client/decode.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface GridParams {
  liquidity: number;       // pm-AMM L0, whole collateral units
  freezeSecs: (horizon: number) => number;
  maxTradeBps: number;
  /** Starting YES price for a cell, bps. */
  initPriceBps: (thresholdBps: number, horizonSecs: number) => number;
  /** Replace a pool when fewer than this many seconds are left. */
  rollAheadSecs: (horizon: number) => number;
}

export const DEFAULT_GRID: GridParams = {
  liquidity: 2_000,
  freezeSecs: (h) => Math.min(120, Math.floor(h / 10)),
  maxTradeBps: 1_000,
  // Calm-market prior: higher odds for tight thresholds and long horizons.
  initPriceBps: (t, h) => Math.max(50, Math.min(4_000, Math.round(600 * (200 / t) * Math.sqrt(h / 3_600)))),
  rollAheadSecs: (h) => Math.min(300, Math.floor(h / 4)),
};

/** Which cells need a new pool now. Pure, for tests. */
export function cellsToRoll(risk: { nThresholds: number; nHorizons: number; thresholdsBps: number[]; horizonsSecs: number[]; pools: string[][] }, poolEnds: Map<string, number>, now: number, g = DEFAULT_GRID) {
  const out: { i: number; j: number; threshold: number; horizon: number; current: string | null }[] = [];
  for (let i = 0; i < risk.nThresholds; i++) for (let j = 0; j < risk.nHorizons; j++) {
    const cur = risk.pools[i][j];
    const empty = !cur || cur === PublicKey.default.toBase58();
    const end = empty ? 0 : poolEnds.get(cur) ?? 0;
    if (empty || end - now <= g.rollAheadSecs(risk.horizonsSecs[j])) {
      out.push({ i, j, threshold: risk.thresholdsBps[i], horizon: risk.horizonsSecs[j], current: empty ? null : cur });
    }
  }
  return out;
}

export async function ensureGrid(t: Trader, riskKey: PublicKey, collateralMint: PublicKey, g = DEFAULT_GRID, log = console.log): Promise<number> {
  const p = t.programs as any;
  const risk = await p.risk_controller.account.riskMarket.fetch(riskKey);
  const feedKey: PublicKey = risk.feed;
  const pools = await p.canary.account.pool.all();
  const ends = new Map<string, number>(pools.map((x: any) => [x.publicKey.toBase58(), Number(x.account.windowEnd)]));
  const now = Math.floor(Date.now() / 1000);
  const grid = { ...risk, pools: (risk.pools as PublicKey[][]).map((r) => r.map((k) => k.toBase58())) };
  const todo = cellsToRoll(grid, ends, now, g);
  let made = 0;
  for (const c of todo) {
    // Start a little in the future so the window survives confirmation time.
    const start = now + 5;
    const end = start + c.horizon;
    await t.send([await p.oracle_aggregator.methods.openWindow(new BN(start), new BN(end)).accounts({ marketFeed: feedKey }).instruction()]);
    const feed = decodeFeed((await t.programs.connection.getAccountInfo(feedKey))!.data as Buffer);
    const index = feed.windows.findIndex((w) => w.active && w.start === BigInt(start) && w.end === BigInt(end));
    if (index < 0) throw new Error("window not recorded");
    const pool = pda.poolPda(feedKey, c.threshold, start, end);
    const create = await p.canary.methods.createPool({
      thresholdBps: c.threshold, windowIndex: index, windowStart: new BN(start), windowEnd: new BN(end),
      liquidity: new BN(g.liquidity), initPriceBps: g.initPriceBps(c.threshold, c.horizon), freezeSecs: new BN(g.freezeSecs(c.horizon)), maxTradeBps: g.maxTradeBps,
    }).accounts({
      pool, feed: feedKey, collateralMint, yesMint: pda.yesMintPda(pool), noMint: pda.noMintPda(pool), vault: pda.poolVaultPda(pool),
      creatorCollateral: t.ata(collateralMint), creator: t.me, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction();
    const register = await p.risk_controller.methods.registerPool(c.i, c.j)
      .accounts({ riskMarket: riskKey, pool, current: c.current ? new PublicKey(c.current) : null })
      .instruction();
    try {
      await t.send([create, register], 800_000);
      made++;
      log(JSON.stringify({ msg: "pool created", threshold: c.threshold, horizon: c.horizon, pool: pool.toBase58(), end }));
    } catch (e) {
      // The old pool may still count (CellOccupied): retry on the next pass.
      log(JSON.stringify({ msg: "pool roll deferred", threshold: c.threshold, horizon: c.horizon, error: String(e).slice(0, 200) }));
    }
  }
  return made;
}


