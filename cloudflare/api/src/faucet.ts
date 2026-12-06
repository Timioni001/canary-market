// Builds and sends one faucet drip: devnet SOL for fees, the recipient's
// test USDC account if missing, and test USDC. The faucet wallet sends from
// its own balance. It is not the mint authority, so a leaked faucet key can
// only lose what the faucet holds.

import {
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Blockhash,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import { findAssociatedTokenPda, getCreateAssociatedTokenIdempotentInstruction, getTransferCheckedInstruction, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";

export const USDC_DECIMALS = 6;

export interface Drip { usdc: number; lamports: bigint }

/** The instructions of one drip, in order. Pure: no network access. */
export async function dripInstructions(faucet: TransactionSigner, wallet: Address, mint: Address, drip: Drip): Promise<Instruction[]> {
  const [source] = await findAssociatedTokenPda({ owner: faucet.address, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const [destination] = await findAssociatedTokenPda({ owner: wallet, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const out: Instruction[] = [];
  if (drip.lamports > 0n) out.push(getTransferSolInstruction({ source: faucet, destination: wallet, amount: lamports(drip.lamports) }));
  out.push(getCreateAssociatedTokenIdempotentInstruction({ payer: faucet, ata: destination, owner: wallet, mint }));
  out.push(getTransferCheckedInstruction({ source, mint, destination, authority: faucet, amount: BigInt(drip.usdc) * 10n ** BigInt(USDC_DECIMALS), decimals: USDC_DECIMALS }));
  return out;
}

/** Signs the drip with the faucet key and returns the wire transaction and its signature. */
export async function signDrip(faucet: TransactionSigner, wallet: Address, mint: Address, drip: Drip, latest: { blockhash: Blockhash; lastValidBlockHeight: bigint }) {
  const ixs = await dripInstructions(faucet, wallet, mint, drip);
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(faucet, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(latest, m),
    (m) => appendTransactionMessageInstructions(ixs, m),
  );
  const tx = await signTransactionMessageWithSigners(message);
  return { wire: getBase64EncodedWireTransaction(tx), signature: getSignatureFromTransaction(tx) };
}

export interface FaucetConfig { rpcUrl: string; secretKey: string; mint: string; drip: Drip }

/** Sends one drip and returns the transaction signature. Preflight simulation catches an empty faucet. */
export async function sendDrip(cfg: FaucetConfig, wallet: string): Promise<string> {
  const rpc = createSolanaRpc(cfg.rpcUrl);
  const faucet = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(cfg.secretKey) as number[]));
  const { value: latest } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const { wire, signature } = await signDrip(faucet, address(wallet), address(cfg.mint), cfg.drip, latest);
  await rpc.sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed" }).send();
  return signature;
}
