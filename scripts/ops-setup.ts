/**
 * Prepare the wallets the hosted operator (cloudflare/ops) signs with.
 *
 *   KEYPAIR=<admin> OPS_KEYPAIR=<operator> npm run ops-setup
 *
 * The operator gets its own hot wallet, so the admin key (the programs'
 * upgrade authority) never leaves your machine. This script, run by the admin:
 *   - funds the operator with SOL and dUSDC (stake plus canary pool liquidity)
 *   - registers it as a staked keeper and as a reference price publisher
 *   - creates one agent wallet per role in AGENTS_DIR, funded, with a margin account
 *   - writes the agents' keys as one JSON object to AGENT_KEYS_OUT (mode 0600)
 *     for `wrangler secret put AGENT_KEYS`
 *
 * Env: RPC_URL, KEYPAIR, OPS_KEYPAIR, AGENTS (per role, default 1), AGENTS_DIR
 * (default .agents), OPS_SOL (default 1), AGENT_SOL (default 0.15),
 * AGENT_KEYS_OUT (default .agents/agent-keys.json). Safe to run again.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { BN } from "../client/anchor.ts";
import { connect, loadKeypair } from "../client/programs.ts";
import { Trader } from "../client/trade.ts";
import * as pda from "../client/pda.ts";
import { decodeFeed } from "../client/decode.ts";
import { loadConfig } from "./setup.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
const ROLES = ["mm", "momentum", "canary-mm", "informed", "hedger"] as const;
const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ msg, ...extra }));
const units = (x: number) => BigInt(Math.round(x * 1e6));

async function topUp(admin: Trader, to: PublicKey, sol: number) {
  const c = admin.programs.connection;
  const have = await c.getBalance(to);
  const want = Math.round(sol * LAMPORTS_PER_SOL);
  if (have < want * 0.5) await admin.send([SystemProgram.transfer({ fromPubkey: admin.me, toPubkey: to, lamports: want - have })]);
  return (Math.max(have, want)) / LAMPORTS_PER_SOL;
}

async function main() {
  const cfg = loadConfig();
  const base = connect();
  const admin = new Trader(base, loadKeypair());
  const c = base.connection;
  const mint = new PublicKey(cfg.collateralMint);
  const feed = new PublicKey(cfg.feed);
  if (!process.env.OPS_KEYPAIR) throw new Error("set OPS_KEYPAIR to the operator wallet file");
  const opsKp = loadKeypair(process.env.OPS_KEYPAIR);
  const ops = new Trader(base, opsKp);
  const p = ops.programs as any;

  // ---- operator wallet
  const sol = await topUp(admin, ops.me, Number(process.env.OPS_SOL ?? 1));
  const opsAta = await getOrCreateAssociatedTokenAccount(c, admin.wallet, mint, ops.me);
  // Stake plus about 2,500 canary pools of liquidity (2,000 dUSDC each).
  if (opsAta.amount < units(1_000_000)) await mintTo(c, admin.wallet, mint, opsAta.address, admin.wallet, units(5_000_000));
  log("operator funded", { wallet: ops.me.toBase58(), sol });

  const registry = pda.registryPda();
  const keeper = pda.keeperPda(registry, ops.me);
  if (!(await c.getAccountInfo(keeper))) {
    await ops.send([await p.keeper_registry.methods.register(new BN(units(1_000).toString())).accounts({
      registry, stakeVault: pda.stakeVaultPda(registry), keeper, ownerTokens: opsAta.address, owner: ops.me,
      tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).instruction()]);
    log("operator registered as keeper", { keeper: keeper.toBase58() });
  }
  const feedState = decodeFeed((await c.getAccountInfo(feed))!.data as Buffer);
  if (!feedState.publishers.some((x) => x.active && x.authority.equals(ops.me))) {
    await ops.send([await p.oracle_aggregator.methods.registerPublisher().accounts({ marketFeed: feed, keeper, authority: ops.me }).instruction()]);
    log("operator registered as reference publisher");
  }

  // ---- agents
  const dir = process.env.AGENTS_DIR ?? ".agents";
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const per = Number(process.env.AGENTS ?? 1);
  const keys: Record<string, number[]> = {};
  for (const role of ROLES) for (let n = 0; n < per; n++) {
    const name = `${role}-${n}`;
    const file = `${dir}/${name}.json`;
    if (!existsSync(file)) writeFileSync(file, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
    const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(file, "utf8"))));
    const agent = new Trader(base, kp);
    await topUp(admin, kp.publicKey, Number(process.env.AGENT_SOL ?? 0.15));
    const ata = await getOrCreateAssociatedTokenAccount(c, admin.wallet, mint, kp.publicKey);
    const want = role === "mm" ? 50_000 : 5_000;
    if (ata.amount < units(want / 2)) await mintTo(c, admin.wallet, mint, ata.address, admin.wallet, units(want));
    const hasMargin = (await c.getAccountInfo(agent.margin)) !== null;
    const ixs = await agent.openAccount(mint, hasMargin ? 0n : units(want * 0.8));
    if (ixs.length) await agent.send(ixs);
    keys[name] = [...kp.secretKey];
    log("agent ready", { agent: name, wallet: kp.publicKey.toBase58() });
  }
  const out = process.env.AGENT_KEYS_OUT ?? `${dir}/agent-keys.json`;
  writeFileSync(out, JSON.stringify(keys), { mode: 0o600 });
  log("agent keys written", { file: out, agents: Object.keys(keys).length });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
