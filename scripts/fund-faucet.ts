/**
 * Stocks the faucet wallet used by the API Worker (cloudflare/api).
 *
 *   FAUCET=<faucet wallet address> npm run fund-faucet
 *
 * Env: RPC_URL, KEYPAIR (admin and dUSDC mint authority), FAUCET (required),
 * FAUCET_USDC (default 1,000,000), FAUCET_SOL (default 2).
 *
 * Mints dUSDC to the faucet's token account and tops its SOL up to the
 * target. The faucet holds no authority: if its key leaks, only these funds
 * are at risk. Run `npm run setup` first so the dUSDC mint exists.
 */
import { Connection, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { loadKeypair, rpcUrl } from "../client/programs.ts";
import { loadConfig } from "./setup.ts";

const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ msg, ...extra }));

async function main() {
  if (!process.env.FAUCET) throw new Error("set FAUCET to the faucet wallet address");
  const faucet = new PublicKey(process.env.FAUCET);
  const usdc = Number(process.env.FAUCET_USDC ?? 1_000_000);
  const sol = Number(process.env.FAUCET_SOL ?? 2);
  const admin = loadKeypair();
  const c = new Connection(rpcUrl(), "confirmed");
  const mint = new PublicKey(loadConfig().collateralMint);

  const ata = await getOrCreateAssociatedTokenAccount(c, admin, mint, faucet);
  const want = BigInt(Math.round(usdc * 1e6));
  if (ata.amount < want) await mintTo(c, admin, mint, ata.address, admin, want - ata.amount);

  const have = await c.getBalance(faucet);
  const target = Math.round(sol * LAMPORTS_PER_SOL);
  if (have < target) {
    await sendAndConfirmTransaction(c, new Transaction().add(SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: faucet, lamports: target - have })), [admin]);
  }
  log("faucet funded", { faucet: faucet.toBase58(), mint: mint.toBase58(), usdc, sol: Math.max(have, target) / LAMPORTS_PER_SOL });
}

main().catch((e) => { console.error(e); process.exit(1); });
