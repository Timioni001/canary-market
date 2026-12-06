import { test } from "node:test";
import assert from "node:assert/strict";
import { address, generateKeyPairSigner, type Blockhash } from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { dripInstructions, signDrip } from "./faucet.ts";

const MINT = address("So11111111111111111111111111111111111111112");

test("a drip sends SOL, creates the token account if missing, then sends test USDC", async () => {
  const faucet = await generateKeyPairSigner();
  const wallet = (await generateKeyPairSigner()).address;
  const ixs = await dripInstructions(faucet, wallet, MINT, { usdc: 10_000, lamports: 50_000_000n });
  assert.deepEqual(ixs.map((i) => i.programAddress), [SYSTEM_PROGRAM_ADDRESS, ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS]);
  // transferChecked data: discriminator 12, amount u64 LE, decimals u8.
  const data = ixs[2].data!;
  assert.equal(data[0], 12);
  assert.equal(new DataView(data.buffer, data.byteOffset + 1, 8).getBigUint64(0, true), 10_000_000_000n);
  assert.equal(data[9], 6);
});

test("SOL is skipped when the drip has none", async () => {
  const faucet = await generateKeyPairSigner();
  const ixs = await dripInstructions(faucet, (await generateKeyPairSigner()).address, MINT, { usdc: 1, lamports: 0n });
  assert.equal(ixs.length, 2);
});

test("the drip is signed by the faucet as fee payer", async () => {
  const faucet = await generateKeyPairSigner();
  const latest = { blockhash: "11111111111111111111111111111111" as Blockhash, lastValidBlockHeight: 100n };
  const { wire, signature } = await signDrip(faucet, (await generateKeyPairSigner()).address, MINT, { usdc: 5, lamports: 1n }, latest);
  assert.ok(wire.length > 200);
  assert.match(signature, /^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
});
