/**
 * Exit Canary Markets in Desert Mode with nothing but an RPC and your key.
 * No keeper, no indexer, no frontend.
 *
 *   KEYPAIR=~/.config/solana/id.json RPC_URL=https://api.devnet.solana.com npm run desert-exit
 *
 * Steps, each skipped when already done:
 *   1. trigger Desert Mode if keepers have been silent long enough
 *   2. settle every market at its reference TWAP
 *   3. close your positions and withdraw your whole margin balance
 *   4. withdraw your protection vault shares, senior tranche first
 * With DRY_RUN=1 it prints the state and the plan and sends nothing.
 */
import { Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import * as d from "../client/desert.ts";

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ msg, ...extra }, (_, v) => (typeof v === "bigint" ? v.toString() : v instanceof PublicKey ? v.toBase58() : v)));

/** Protection vault LP positions, by the LpPosition discriminator and owner. */
const LP_DISCRIMINATOR = [105, 241, 37, 200, 224, 2, 252, 90];

async function main() {
  const conn = new Connection(process.env.RPC_URL ?? "https://api.devnet.solana.com", "confirmed");
  const path = (process.env.KEYPAIR ?? "~/.config/solana/id.json").replace(/^~/, homedir());
  const me = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
  const dry = process.env.DRY_RUN === "1";
  const send = async (label: string, ixs: TransactionInstruction[]) => {
    if (dry) return log(`would send ${label}`);
    const sig = await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [me]);
    log(label, { sig });
  };

  const exchangeKey = d.exchangeAddress();
  const info = await conn.getAccountInfo(exchangeKey);
  if (!info) throw new Error("exchange not found on this cluster");
  let ex = d.decodeExchange(info.data);
  const slot = BigInt(await conn.getSlot("confirmed"));
  log("exchange", { desert: ex.desert, lastCrankSlot: ex.lastCrankSlot, desertAfterSlots: ex.desertAfterSlots, slot });

  if (!ex.desert) {
    const left = d.slotsUntilDesert(ex, slot);
    if (left === null) throw new Error("Desert Mode is disabled on this exchange");
    if (left > 0n) {
      log("keepers are alive: use the normal withdraw", { slotsUntilDesert: left });
      return;
    }
    await send("trigger_desert_mode", [d.triggerDesertIx(exchangeKey)]);
    if (!dry) ex = d.decodeExchange((await conn.getAccountInfo(exchangeKey))!.data);
  }

  const marketKeys = Array.from({ length: ex.nMarkets }, (_, i) => d.marketAddress(i));
  const marketInfos = await conn.getMultipleAccountsInfo(marketKeys);
  const markets = marketKeys.map((market, i) => ({ market, ...d.decodeMarket(marketInfos[i]!.data), settled: d.decodeMarket(marketInfos[i]!.data).settlePrice > 0n }));
  for (const m of markets.filter((x) => !x.settled)) await send(`settle_market_desert ${m.index}`, [d.settleMarketDesertIx(m.market, m.feed, exchangeKey)]);

  const margin = d.marginAddress(exchangeKey, me.publicKey);
  if (await conn.getAccountInfo(margin)) {
    await send("desert_exit", [
      d.createAtaIdempotentIx(me.publicKey, me.publicKey, ex.collateralMint),
      d.desertExitIx({ owner: me.publicKey, exchange: ex, exchangeKey, markets }),
    ]);
  } else log("no margin account");

  const lps = await conn.getProgramAccounts(d.PROTECTION, {
    filters: [{ memcmp: { offset: 0, bytes: encode58(LP_DISCRIMINATOR) } }, { memcmp: { offset: 8, bytes: me.publicKey.toBase58() } }],
  });
  for (const { account } of lps) {
    const lp = d.decodeLp(account.data);
    const vault = await conn.getAccountInfo(lp.vault);
    if (!vault) continue;
    const vaultToken = new PublicKey(vault.data.subarray(8 + 1 + 32 * 3, 8 + 1 + 32 * 4));
    for (const [tranche, shares] of [[0, lp.seniorShares], [1, lp.juniorShares]] as const) {
      if (shares <= 0n) continue;
      try {
        await send(`desert_withdraw tranche ${tranche}`, [d.desertWithdrawIx({ owner: me.publicKey, vault: lp.vault, vaultToken, mint: ex.collateralMint, tranche, shares, exchange: exchangeKey })]);
      } catch (e) {
        log("tranche not payable yet (senior is paid first)", { tranche, error: String(e).slice(0, 200) });
      }
    }
  }
  log("done");
}

function encode58(bytes: number[]): string {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = bytes.reduce((a, b) => a * 256n + BigInt(b), 0n), s = "";
  while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = "1" + s; else break; }
  return s;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
