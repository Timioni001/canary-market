/**
 * Devnet bootstrap. Idempotent: every step is skipped if its account exists.
 *
 *   npm run setup
 *
 * Env: RPC_URL, KEYPAIR (admin, needs ~3 devnet SOL), AGENTS (agents per
 * role, default 2), SWITCHBOARD_FEED (optional: a SOL/USD pull feed to add
 * to the reference median; without it the reference is the stake-weighted
 * median of keeper publishers).
 *
 * Creates:
 *   - dUSDC, a 6-decimal test collateral mint we control (devnet USDC is
 *     not mintable), recorded in .canary/devnet.json
 *   - SOL-PERP market feed (Pyth SOL/USD trading feed; reference from staked
 *     keeper publishers, plus Switchboard when SWITCHBOARD_FEED is set)
 *   - the admin's keeper registered as the first reference publisher
 *   - the public risk oracle account (U6)
 *   - risk market with the 3 x 3 canary grid (2/5/10% x 15m/1h/4h)
 *   - keeper registry, protection vaults (tranched LP + insurance hedge)
 *   - perp exchange and SOL-PERP market (book and queue pre-allocated)
 *   - the canary grid pools
 *   - agent wallets in .agents/, funded with SOL and dUSDC, with margin accounts
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { BN } from "../client/anchor.ts";
import { connect, loadKeypair } from "../client/programs.ts";
import { Trader } from "../client/trade.ts";
import { PROGRAM_IDS as P, PYTH_SOL_USD, THRESHOLDS_BPS, HORIZONS_SECS } from "../client/ids.ts";
import { ORDER_BOOK_SIZE, EVENT_QUEUE_SIZE } from "../client/layout.ts";
import { fromNumber } from "../client/fp.ts";
import * as pda from "../client/pda.ts";
import { decodeFeed } from "../client/decode.ts";
import { ensureGrid } from "./lib/grid.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
const CONFIG = ".canary/devnet.json";
const ROLES = ["mm", "momentum", "canary-mm", "informed", "hedger"] as const;
const MARKET = "SOL-PERP";
const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ msg, ...extra }));
const exists = async (t: Trader, k: PublicKey) => (await t.programs.connection.getAccountInfo(k)) !== null;
const i128 = (x: bigint) => new BN(x.toString());

export interface DevnetConfig { collateralMint: string; feed: string; risk: string; market: string; lpVault: string; insuranceVault: string; registry: string }

export function loadConfig(): DevnetConfig {
  if (!existsSync(CONFIG)) throw new Error(`${CONFIG} not found: run \`npm run setup\` first`);
  return JSON.parse(readFileSync(CONFIG, "utf8"));
}

async function main() {
  const base = connect();
  const admin = new Trader(base, loadKeypair());
  const p = admin.programs as any;
  const c = base.connection;
  const units = (x: number) => BigInt(Math.round(x * 1e6));
  log("admin", { wallet: admin.me.toBase58(), sol: (await c.getBalance(admin.me)) / LAMPORTS_PER_SOL });

  // ---- collateral
  mkdirSync(".canary", { recursive: true });
  const cfg: Partial<DevnetConfig> = existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, "utf8")) : {};
  if (!cfg.collateralMint) {
    const mint = await createMint(c, admin.wallet, admin.me, null, 6);
    cfg.collateralMint = mint.toBase58();
    log("created dUSDC", { mint: cfg.collateralMint });
  }
  const mint = new PublicKey(cfg.collateralMint);
  const adminAta = await getOrCreateAssociatedTokenAccount(c, admin.wallet, mint, admin.me);
  if (adminAta.amount < units(500_000)) await mintTo(c, admin.wallet, mint, adminAta.address, admin.wallet, units(2_000_000));

  // ---- oracle feed
  const marketId = pda.marketId(MARKET);
  const feed = pda.feedPda(marketId);
  if (!(await exists(admin, feed))) {
    const sb = process.env.SWITCHBOARD_FEED;
    await admin.send([await p.oracle_aggregator.methods.initMarketFeed({
      marketId: [...marketId], pythFeedId: [...Buffer.from(PYTH_SOL_USD, "hex")], switchboardFeed: sb ? new PublicKey(sb) : PublicKey.default,
      maxAgeSecs: new BN(60), maxRefStalenessSlots: new BN(150), maxConfBps: 100, alertBps: 150,
      reference: {
        // Switchboard counts as much as 1,000 dUSDC of keeper stake when configured.
        sbWeight: new BN(sb ? units(1_000).toString() : 0), minSources: 1, maxPubAgeSecs: new BN(60),
        minPublisherStake: new BN(units(100).toString()), slashDevBps: 300, strikeLimit: 5,
      },
    }).accounts({ marketFeed: feed, admin: admin.me, systemProgram: SystemProgram.programId }).instruction()]);
    log("feed initialized", { feed: feed.toBase58() });
  }

  // ---- risk market
  const risk = pda.riskPda(feed);
  if (!(await exists(admin, risk))) {
    await admin.send([await p.risk_controller.methods.initRiskMarket({
      thresholdsBps: [...THRESHOLDS_BPS], horizonsSecs: [...HORIZONS_SECS], oiCap: new BN(5_000_000), accountCap: new BN(500_000),
    }).accounts({ riskMarket: risk, feed, admin: admin.me, systemProgram: SystemProgram.programId }).instruction()]);
    log("risk market initialized", { risk: risk.toBase58() });
  }
  const riskOracle = pda.riskOraclePda(risk);
  if (!(await exists(admin, riskOracle))) {
    await admin.send([await p.risk_controller.methods.initRiskOracle()
      .accounts({ riskMarket: risk, riskOracle, payer: admin.me, systemProgram: SystemProgram.programId }).instruction()]);
    log("risk oracle initialized", { riskOracle: riskOracle.toBase58() });
  }

  // ---- keeper registry (rewards paid in dUSDC)
  const registry = pda.registryPda();
  if (!(await exists(admin, registry))) {
    await admin.send([await p.keeper_registry.methods.initRegistry({
      minStake: new BN(units(100).toString()), slashBps: 1_000,
      rewards: [units(0.01), units(0.02), units(0.05), units(0.005), units(0.1)].map((x) => new BN(x.toString())), dutyBonus: new BN(units(0.01).toString()),
    }).accounts({
      registry, mint, stakeVault: pda.stakeVaultPda(registry), rewardVault: pda.rewardVaultPda(registry), admin: admin.me,
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction()]);
    log("registry initialized");
  }
  const myKeeper = pda.keeperPda(registry, admin.me);
  if (!(await exists(admin, myKeeper))) {
    await admin.send([await p.keeper_registry.methods.register(new BN(units(1_000).toString())).accounts({
      registry, stakeVault: pda.stakeVaultPda(registry), keeper: myKeeper, ownerTokens: adminAta.address, owner: admin.me,
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction()]);
    log("admin registered as keeper");
  }
  const feedState = decodeFeed((await c.getAccountInfo(feed))!.data as Buffer);
  if (!feedState.publishers.some((x) => x.active && x.authority.equals(admin.me))) {
    await admin.send([await p.oracle_aggregator.methods.registerPublisher()
      .accounts({ marketFeed: feed, keeper: myKeeper, authority: admin.me }).instruction()]);
    log("admin keeper registered as reference publisher");
  }

  // ---- protection vaults
  const exchange = pda.exchangePda();
  const vaults: Record<0 | 1, PublicKey> = { 0: pda.protVaultPda(risk, 0), 1: pda.protVaultPda(risk, 1) };
  for (const kind of [0, 1] as const) {
    if (await exists(admin, vaults[kind])) continue;
    await admin.send([await p.protection.methods.initVault({
      kind, seniorTargetBps: kind === 0 ? 800 : 0, budgetBps: kind === 0 ? 50 : 200, protectStateMin: 1, perpExchange: exchange,
    }).accounts({
      vault: vaults[kind], riskMarket: risk, collateralMint: mint, vaultToken: pda.protTokenPda(vaults[kind]), admin: admin.me,
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction()]);
    log("vault initialized", { kind, vault: vaults[kind].toBase58() });
  }

  // ---- perp exchange and market
  if (!(await exists(admin, exchange))) {
    await admin.send([await p.perp_engine.methods.initExchange({
      protectionFeeAccount: pda.protTokenPda(vaults[0]), keeperFeeAccount: pda.rewardVaultPda(registry),
      insuranceShareBps: 4_000, protectionShareBps: 4_000, keeperShareBps: 2_000,
      // About a day of slots (400 ms each) without any keeper crank.
      desertAfterSlots: new BN(216_000),
      baseBond: new BN(units(10_000).toString()),
      bondOddsMultBps: 100_000,
    }).accounts({ exchange, collateralMint: mint, vault: pda.exchangeVaultPda(exchange), admin: admin.me, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId }).instruction()]);
    log("exchange initialized", { exchange: exchange.toBase58() });
  }
  const market = pda.perpMarketPda(0);
  if (!(await exists(admin, market))) {
    const book = Keypair.generate(), queue = Keypair.generate();
    const alloc = async (k: Keypair, space: number): Promise<TransactionInstruction> =>
      SystemProgram.createAccount({ fromPubkey: admin.me, newAccountPubkey: k.publicKey, space, lamports: await c.getMinimumBalanceForRentExemption(space), programId: P.perpEngine });
    const init = await p.perp_engine.methods.initMarket({
      tickSize: i128(fromNumber(0.01)), lotSize: i128(fromNumber(0.01)), imBps: 1_000, mmBps: 500, takerFeeBps: 5, bandBps: 300, maxPriceAgeSecs: new BN(60),
    }).accounts({ exchange, market, feed, riskMarket: risk, book: book.publicKey, eventQueue: queue.publicKey, admin: admin.me, systemProgram: SystemProgram.programId }).instruction();
    // Signed by the two new accounts as well as the admin.
    const ixs = [await alloc(book, ORDER_BOOK_SIZE), await alloc(queue, EVENT_QUEUE_SIZE), init];
    await sendWithSigners(admin, ixs, [book, queue]);
    log("market initialized", { market: market.toBase58(), book: book.publicKey.toBase58(), queue: queue.publicKey.toBase58() });
  }

  // ---- insurance fund seed and vault liquidity in both tranches
  const ex = await p.perp_engine.account.exchange.fetch(exchange);
  if (BigInt(ex.insurance.toString()) === 0n) {
    await admin.send([await p.perp_engine.methods.fundInsurance(new BN(units(25_000).toString())).accounts({
      exchange, vault: pda.exchangeVaultPda(exchange), funderCollateral: adminAta.address, funder: admin.me, tokenProgram: TOKEN_PROGRAM_ID,
    }).instruction()]);
    log("insurance funded");
  }
  for (const [kind, tranche, amount] of [[0, 0, 60_000], [0, 1, 15_000]] as const) {
    const v = await p.protection.account.vault.fetch(vaults[kind]);
    const shares = BigInt((tranche === 0 ? v.seniorShares : v.juniorShares).toString());
    if (shares > 0n) continue;
    await admin.send([await p.protection.methods.deposit(tranche, new BN(units(amount).toString())).accounts({
      vault: vaults[kind], vaultToken: pda.protTokenPda(vaults[kind]), riskMarket: risk, lp: pda.lpPda(vaults[kind], admin.me),
      ownerCollateral: adminAta.address, owner: admin.me, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction()]);
    log("vault deposit", { kind, tranche, amount });
  }

  // The insurance hedge vault holds no tranches: fund it directly, then mark
  // its NAV so the auto-protection budget sees the balance.
  const insToken = pda.protTokenPda(vaults[1]);
  const insBal = await c.getTokenAccountBalance(insToken);
  if (BigInt(insBal.value.amount) === 0n) {
    const { createTransferInstruction } = await import("@solana/spl-token");
    await admin.send([
      createTransferInstruction(adminAta.address, insToken, admin.me, units(20_000)),
      await p.protection.methods.updateNav().accounts({ vault: vaults[1], vaultToken: insToken }).instruction(),
    ]);
    log("insurance hedge vault funded");
  }

  // ---- canary grid
  const made = await ensureGrid(admin, risk, mint);
  log("canary grid", { created: made });

  // ---- agents
  const dir = process.env.AGENTS_DIR ?? ".agents";
  mkdirSync(dir, { recursive: true });
  const per = Number(process.env.AGENTS ?? 2);
  for (const role of ROLES) for (let n = 0; n < per; n++) {
    const file = `${dir}/${role}-${n}.json`;
    if (!existsSync(file)) writeFileSync(file, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
    const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(file, "utf8"))));
    const agent = new Trader(base, kp);
    if ((await c.getBalance(kp.publicKey)) < 0.05 * LAMPORTS_PER_SOL) {
      await admin.send([SystemProgram.transfer({ fromPubkey: admin.me, toPubkey: kp.publicKey, lamports: 0.2 * LAMPORTS_PER_SOL })]);
    }
    const ata = await getOrCreateAssociatedTokenAccount(c, admin.wallet, mint, kp.publicKey);
    const want = role === "mm" ? 50_000 : 5_000;
    if (ata.amount < units(want / 2)) await mintTo(c, admin.wallet, mint, ata.address, admin.wallet, units(want));
    const ixs = await agent.openAccount(mint, (await exists(agent, agent.margin)) ? 0n : units(want * 0.8));
    if (ixs.length) await agent.send(ixs);
    log("agent ready", { agent: `${role}-${n}`, wallet: kp.publicKey.toBase58() });
  }

  const out: DevnetConfig = {
    collateralMint: mint.toBase58(), feed: feed.toBase58(), risk: risk.toBase58(), market: market.toBase58(),
    lpVault: vaults[0].toBase58(), insuranceVault: vaults[1].toBase58(), registry: registry.toBase58(),
  };
  writeFileSync(CONFIG, JSON.stringify(out, null, 2));
  log("setup complete", { ...out });
}

async function sendWithSigners(t: Trader, ixs: TransactionInstruction[], extra: Keypair[]) {
  const { TransactionMessage, VersionedTransaction, ComputeBudgetProgram } = await import("@solana/web3.js");
  const c = t.programs.connection;
  const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash("confirmed");
  const msg = new TransactionMessage({ payerKey: t.me, recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...ixs] }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  tx.sign([t.wallet, ...extra]);
  const sig = await c.sendTransaction(tx);
  const res = await c.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(res.value.err)}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
