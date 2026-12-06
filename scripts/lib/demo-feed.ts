import { createHash } from "node:crypto";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { PROGRAM_IDS as P } from "../../client/ids.ts";

/** Anchor instruction discriminator: first 8 bytes of sha256("global:<name>"). */
export const discriminator = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);

/**
 * oracle_aggregator::set_demo_price(enabled: bool, price: i64), price at 9
 * decimals. Only a `demo-feed` build has it, so it is not in the default
 * IDL and is encoded by hand. Accounts: market_feed (mut), admin (signer).
 */
export function setDemoPriceIx(feed: PublicKey, admin: PublicKey, enabled: boolean, price: bigint): TransactionInstruction {
  const data = Buffer.alloc(17);
  discriminator("set_demo_price").copy(data, 0);
  data.writeUInt8(enabled ? 1 : 0, 8);
  data.writeBigInt64LE(price, 9);
  return new TransactionInstruction({
    programId: P.oracleAggregator,
    keys: [{ pubkey: feed, isSigner: false, isWritable: true }, { pubkey: admin, isSigner: true, isWritable: false }],
    data,
  });
}
