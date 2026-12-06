/**
 * The brief's section 7 scenario, run end to end on devnet. This is a
 * scenario runner only: it records nothing and prints a JSON log line per
 * step with transaction signatures and explorer links.
 *
 *   npm run setup                      # once
 *   npm run keeper & npm run agents &  # cranks, settlement, liquidations, auto-protect
 *   npm run demo
 *
 * Needs the oracle_aggregator built with `--features demo-feed` (step 5
 * calls `set_demo_price`). Without it, step 5 is skipped and says so.
 *
 * Env: RPC_URL, KEYPAIR (the admin from setup: mint authority of dUSDC and
 * feed admin), DEMO_DRIFT_BPS (default 700), DEMO_SETTLE_TIMEOUT_SECS
 * (default 1500), DEMO_STEP_TIMEOUT_SECS (default 240).
 *
 * Steps:
 *   1. Check the seed: market makers on the book, both vault tranches
 *      funded, a full open canary grid.
 *   2. Trader A opens a 10x long and buys one-tap protection.
 *   3. Informed agents buy YES across the shortest horizon.
 *   4. Wait for the keeper's risk updates: state, max leverage, vault
 *      auto-protection.
 *   5. The trading feed drifts 7% from the reference. Positions that are
 *      healthy at the reference price are not liquidated; only genuinely
 *      unhealthy positions go through the liquidation waterfall.
 *   6. Wait for the canaries to settle, then redeem Trader A's YES and
 *      collect the vault's protection.
 *   7. Point to the Replay Lab for the same incident with Canary off.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { getAccount, getOrCreateAssociatedTokenAccount, mintTo, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { connect, loadKeypair, type Programs } from "../client/programs.ts";
import { Trader, fpToNum } from "../client/trade.ts";
import { PROGRAM_IDS as P } from "../client/ids.ts";
import { decodeFeed, decodeBook } from "../client/decode.ts";
import { ammFor } from "../client/amm.ts";
import { loadWorld, slotViews, type World } from "../keeper/chain.ts";
import { loadConfig } from "./setup.ts";
import { setDemoPriceIx } from "./lib/demo-feed.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
const STATES = ["Normal", "Elevated", "Critical", "Halted"];
const OUTCOMES = ["unsettled", "YES", "NO", "VOID"];
const DRIFT_BPS = Number(process.env.DEMO_DRIFT_BPS ?? 700);
const SETTLE_TIMEOUT = Number(process.env.DEMO_SETTLE_TIMEOUT_SECS ?? 1500) * 1000;
const STEP_TIMEOUT = Number(process.env.DEMO_STEP_TIMEOUT_SECS ?? 240) * 1000;
const usd = (raw: bigint | number) => Number(raw) / 1e6;
const units = (x: number) => BigInt(Math.round(x * 1e6));
const tx = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let step = 0;
const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ step, msg, ...extra }));

/** Poll `check` against a fresh world until it returns a value, or time out. */
async function until<T>(p: Programs, what: string, check: (w: World) => T | undefined | null | false, timeout = STEP_TIMEOUT, every = 4_000): Promise<T | null> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const v = check(await loadWorld(p));
    if (v) return v;
    await sleep(every);
  }
  log(`timed out waiting for ${what}`, { seconds: timeout / 1000 });
  return null;
}

function loadWallet(file: string): Keypair {
  mkdirSync(".agents", { recursive: true });
  if (!existsSync(file)) writeFileSync(file, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(file, "utf8"))));
}

async function fund(admin: Trader, mint: PublicKey, who: Keypair, usdc: number) {
  const c = admin.programs.connection;
  if ((await c.getBalance(who.publicKey)) < 0.05 * LAMPORTS_PER_SOL) {
    await admin.send([SystemProgram.transfer({ fromPubkey: admin.me, toPubkey: who.publicKey, lamports: 0.2 * LAMPORTS_PER_SOL })]);
  }
  const ata = await getOrCreateAssociatedTokenAccount(c, admin.wallet, mint, who.publicKey);
  if (ata.amount < units(usdc)) await mintTo(c, admin.wallet, mint, ata.address, admin.wallet, units(usdc) - ata.amount);
}

async function main() {
  const cfg = loadConfig();
  const base = connect();
  const admin = new Trader(base, loadKeypair());
  const p = admin.programs;
  const mint = new PublicKey(cfg.collateralMint);
  const feedKey = new PublicKey(cfg.feed);
  const riskKey = new PublicKey(cfg.risk);
  const marketKey = new PublicKey(cfg.market);

  // ---------------------------------------------------------------- 1. seed
  step = 1;
  let w = await loadWorld(p);
  const market = () => w.markets.find((m) => m.publicKey.equals(marketKey))!;
  const risk = () => w.risks.find((r) => r.publicKey.equals(riskKey))!.account;
  if (!w.markets.find((m) => m.publicKey.equals(marketKey))) throw new Error("SOL-PERP market not found: run `npm run setup` first");
  const bookInfo = await p.connection.getAccountInfo(market().account.book);
  const book = bookInfo ? decodeBook(bookInfo.data as Buffer) : { bids: [], asks: [] };
  const lp = w.vaults.find((v) => v.publicKey.toBase58() === cfg.lpVault)!;
  const grid = () => {
    const r = risk();
    const out: { pool: any; threshold: number; horizon: number; price: number }[] = [];
    for (let i = 0; i < r.nThresholds; i++) for (let j = 0; j < r.nHorizons; j++) {
      const pool = w.pools.find((x) => x.publicKey.equals(r.pools[i][j]));
      if (pool) out.push({ pool, threshold: r.thresholdsBps[i], horizon: r.horizonsSecs[j], price: ammFor(pool.account).priceYes(pool.account) });
    }
    return out;
  };
  const open = grid().filter((c) => c.pool.account.status === 0);
  log("seed", {
    bids: book.bids.length, asks: book.asks.length,
    lpSenior: fpToNum(lp.account.seniorValue), lpJunior: fpToNum(lp.account.juniorValue),
    openCanaries: `${open.length} of ${risk().nThresholds * risk().nHorizons}`,
    state: STATES[risk().state],
  });
  if (!book.bids.length || !book.asks.length) log("the book is empty: start `npm run agents` so the market makers quote");
  if (open.length < risk().nThresholds * risk().nHorizons) log("some canary cells are not open: run the keeper with KEEPER_ROLL_GRID=1");

  // ------------------------------------------------- 2. Trader A: 10x long + protection
  step = 2;
  const aKp = loadWallet(".agents/demo-trader-a.json");
  await fund(admin, mint, aKp, 1_500);
  const a = new Trader(base, aKp);
  if (!(await p.connection.getAccountInfo(a.margin))) await a.send(await a.openAccount(mint, units(500)));
  const mark = fpToNum(market().account.mark);
  const notional = 500 * 10;
  const size = notional / mark;
  const sigOpen = await a.send([await a.order(market(), { side: 0, type: 3, price: mark * 1.01, size })]);
  log("Trader A sent a 10x long", { notional, size: +size.toFixed(3), mark, tx: tx(sigOpen) });
  const filled = await until(p, "Trader A's fill", (x) => {
    const mine = x.margins.find((m) => m.publicKey.equals(a.margin));
    const s = mine && slotViews(mine.account).find((v) => v.market === market().account.index);
    return s && Number(s.base) !== 0 ? Number(s.base) / 1e12 : null;
  }, 60_000);
  w = await loadWorld(p);
  const shortest = Math.min(...grid().map((c) => c.horizon));
  const legs = grid().filter((c) => c.horizon === shortest && c.pool.account.status === 0).sort((x, y) => x.threshold - y.threshold);
  let aLegs: typeof legs = [];
  if (filled && legs.length) {
    const mine = w.margins.find((m) => m.publicKey.equals(a.margin))!;
    const { ixs, plan } = await a.hedge(market(), legs.map((l) => l.pool), legs.map((l) => l.price), { equity: fpToNum(mine.account.collateral), notional: Math.abs(filled) * mark });
    const sig = await a.send(ixs, 1_200_000);
    aLegs = legs;
    log("Trader A bought one-tap protection", { base: filled, cost: +plan.cost.toFixed(2), worstLoss: +plan.worstLoss.toFixed(2), legs: legs.map((l) => `${l.threshold / 100}%/${l.horizon / 60}m`), tx: tx(sig) });
  } else {
    log("Trader A has no position or no open short-horizon canaries; protection skipped", { filled });
  }

  // ------------------------------------------------- 3. informed agents buy YES
  step = 3;
  const informed = [0, 1].map((n) => `.agents/informed-${n}.json`).filter(existsSync).map((f) => new Trader(base, loadWallet(f)));
  if (!informed.length) log("no informed agent wallets in .agents/: run `npm run setup`");
  for (const t of informed) {
    await fund(admin, mint, t.wallet, 6_000);
    for (const c of legs) {
      for (let k = 0; k < 3; k++) {
        const fresh = (await loadWorld(p)).pools.find((x) => x.publicKey.equals(c.pool.publicKey))!;
        const px = ammFor(fresh.account).priceYes(fresh.account);
        try {
          const sig = await t.send(await t.buyCanary(fresh, 0, ammFor(fresh.account).sharesForBudget(units(600), px), units(660)));
          log("informed buys YES", { cell: `${c.threshold / 100}%/${c.horizon / 60}m`, priceBefore: +px.toFixed(3), tx: tx(sig) });
        } catch (e) {
          log("informed buy rejected", { cell: `${c.threshold / 100}%/${c.horizon / 60}m`, reason: String(e).slice(0, 160) });
          break;
        }
      }
    }
  }
  w = await loadWorld(p);
  log("surface", { cells: grid().map((c) => `${c.threshold / 100}%/${c.horizon / 60}m=${(c.price * 100).toFixed(1)}%`) });

  // ------------------------------------------------- 4. risk climbs
  step = 4;
  const startLev = fpToNum(risk().maxLeverage);
  const startSpent = fpToNum(lp.account.epochSpent);
  let lastState = risk().state;
  await until(p, "the state to reach Critical", (x) => {
    w = x;
    const r = risk();
    if (r.state !== lastState) {
      log("state change", { from: STATES[lastState], to: STATES[r.state], maxLeverage: +fpToNum(r.maxLeverage).toFixed(2), score: +fpToNum(r.ema).toFixed(3) });
      lastState = r.state;
    }
    return r.state >= 2;
  });
  const v = w.vaults.find((x) => x.publicKey.toBase58() === cfg.lpVault)!;
  log("limits after", { state: STATES[risk().state], maxLeverage: `${startLev.toFixed(1)}x -> ${fpToNum(risk().maxLeverage).toFixed(1)}x`, vaultProtectionSpent: +(fpToNum(v.account.epochSpent) - startSpent).toFixed(2), vaultHoldings: v.account.nHoldings });

  // ------------------------------------------------- 5. the demo feed drifts
  step = 5;
  const insuranceBefore = w.exchangeAccount ? fpToNum(w.exchangeAccount.insurance) : 0;
  const liqBefore = w.margins.filter((m) => m.account.liqCount > 0).length;
  const info = await p.connection.getAccountInfo(feedKey);
  const reference = info ? decodeFeed(info.data as Buffer).health.reference : 0n;
  let demoFeed = reference > 0n;
  for (const bps of [200, 400, DRIFT_BPS]) {
    if (!demoFeed) break;
    const price = (reference * BigInt(10_000 - bps)) / 10_000n;
    try {
      const sig = await admin.send([setDemoPriceIx(feedKey, admin.me, true, price)]);
      log("the trading feed drifts below the reference", { driftBps: bps, tx: tx(sig) });
      await sleep(15_000);
    } catch (e) {
      demoFeed = false;
      log("set_demo_price failed: deploy oracle_aggregator built with --features demo-feed to run this step", { reason: String(e).slice(0, 160) });
    }
  }
  if (demoFeed) {
    await sleep(30_000);
    w = await loadWorld(p);
    const insuranceAfter = w.exchangeAccount ? fpToNum(w.exchangeAccount.insurance) : 0;
    const liqAfter = w.margins.filter((m) => m.account.liqCount > 0).length;
    log("during the drift", {
      state: STATES[risk().state], maxLeverage: +fpToNum(risk().maxLeverage).toFixed(2), reduceOnly: risk().reduceOnly === 1,
      accountsWithPendingLiquidationChecks: liqAfter - liqBefore,
      traderABase: (() => { const m = w.margins.find((x) => x.publicKey.equals(a.margin)); const s = m && slotViews(m.account).find((y) => y.market === market().account.index); return s ? Number(s.base) / 1e12 : 0; })(), insuranceChange: +(insuranceAfter - insuranceBefore).toFixed(2),
      adlDeficit: w.exchangeAccount ? fpToNum(w.exchangeAccount.adlDeficit) : 0,
      note: "positions healthy at the reference price are not liquidated; only genuinely unhealthy positions go through the liquidation waterfall (book, liquidator takeover, insurance, ADL)",
    });
    const sig = await admin.send([setDemoPriceIx(feedKey, admin.me, false, 0n)]);
    log("demo feed restored", { tx: tx(sig) });
  }

  // ------------------------------------------------- 6. settle and pay out
  step = 6;
  const watch = (aLegs.length ? aLegs : legs).map((l) => l.pool.publicKey);
  log("waiting for the short-horizon canaries to settle", { pools: watch.length, timeoutSecs: SETTLE_TIMEOUT / 1000 });
  const settled = await until(p, "settlement", (x) => {
    const ps = watch.map((k) => x.pools.find((q) => q.publicKey.equals(k)));
    return ps.every((q) => q && q.account.status === 2) ? ps : null;
  }, SETTLE_TIMEOUT, 15_000);
  if (settled) {
    for (const q of settled) log("settled", { pool: q!.publicKey.toBase58(), outcome: OUTCOMES[q!.account.outcome] ?? q!.account.outcome });
    // Trader A redeems winning YES.
    for (const q of settled) {
      const yes = await getAccount(p.connection, a.ata(q!.account.yesMint)).catch(() => null);
      if (!yes || yes.amount === 0n || q!.account.outcome === 2) continue;
      const before = (await getAccount(p.connection, a.ata(mint))).amount;
      const sig = await a.send([await a.redeem(q!, 0, yes.amount)]);
      const after = (await getAccount(p.connection, a.ata(mint))).amount;
      log("Trader A redeemed YES", { pool: q!.publicKey.toBase58(), paid: usd(after - before), tx: tx(sig) });
    }
    // The vault collects its protection (permissionless).
    const vault = (await loadWorld(p)).vaults.find((x) => x.publicKey.toBase58() === cfg.lpVault)!;
    const held: PublicKey[] = vault.account.holdings.slice(0, vault.account.nHoldings);
    for (const q of settled.filter((s) => held.some((h) => h.equals(s!.publicKey)))) {
      const seed = (tag: string) => PublicKey.findProgramAddressSync([Buffer.from(tag), vault.publicKey.toBuffer(), q!.publicKey.toBuffer()], P.protection)[0];
      const before = (await getAccount(p.connection, vault.account.vaultToken)).amount;
      const sig = await admin.send([await (p.protection as any).methods.collect().accounts({
        vault: vault.publicKey, vaultToken: vault.account.vaultToken, pool: q!.publicKey, poolVault: q!.account.vault,
        yesMint: q!.account.yesMint, noMint: q!.account.noMint, vaultYes: seed("vyes"), vaultNo: seed("vno"),
        canaryProgram: P.canary, tokenProgram: TOKEN_PROGRAM_ID,
      }).instruction()]);
      const after = (await getAccount(p.connection, vault.account.vaultToken)).amount;
      log("vault collected protection", { pool: q!.publicKey.toBase58(), paid: usd(after - before), tx: tx(sig) });
    }
  }

  // ------------------------------------------------- 7. replay
  step = 7;
  log("compare with Canary off", { open: "/app/replay in the app, same incident with the controller off vs on" });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
