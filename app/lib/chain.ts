// Direct chain reads for Desert Mode (U1), liquidation receipts (U3) and
// the proof of solvency root (U4). Plain JSON-RPC and DataView decoding, so
// pages that use them do not pull in web3.js. The fixed addresses below are
// checked against the PDA derivation in chain.test.ts.

import { getAccounts, getSlot, RPC_URL } from "./rpc.ts";

export const PERP_ENGINE = "4wPL4GWm4nXnivfZYpVKxQ4Rcwh362C7AygDs5cAB3ph";
/** PDA ["exchange"] under the perp engine. */
export const EXCHANGE = "DgqpcLNiWY5RTHtV3XvfXLXMQitcUbcMYYrDNnE5Go7c";
/** PDA ["solvency", exchange]. */
export const SOLVENCY_ROOT = "5sNRpcHyWamvKVxUhtaixVbfQKgwpDUGSxvYCG2atz4J";

export const explorerTx = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
export const explorerAccount = (key: string) => `https://explorer.solana.com/address/${key}?cluster=devnet`;

const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58(b: Uint8Array): string {
  let n = 0n;
  for (const x of b) n = n * 256n + BigInt(x);
  let s = "";
  while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; }
  for (const x of b) { if (x !== 0) break; s = "1" + s; }
  return s;
}

const dv = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const i128 = (d: Uint8Array, o: number) => BigInt.asIntN(128, (dv(d).getBigUint64(o + 8, true) << 64n) | dv(d).getBigUint64(o, true));
const u64 = (d: Uint8Array, o: number) => dv(d).getBigUint64(o, true);
const key = (d: Uint8Array, o: number) => base58(d.subarray(o, o + 32));
const hex = (d: Uint8Array) => Array.from(d, (x) => x.toString(16).padStart(2, "0")).join("");
const same = (d: Uint8Array, disc: readonly number[]) => disc.every((x, i) => d[i] === x);

export const DISC = {
  exchange: [30, 200, 220, 149, 3, 61, 104, 50],
  solvencyRoot: [188, 9, 101, 169, 105, 72, 126, 98],
  liquidationReceipt: [50, 117, 108, 22, 237, 182, 20, 154],
} as const;

/** Fixed-point (1e12) to a float, for display only. */
export const fpNum = (x: bigint) => Number(x) / 1e12;

// ---------- Exchange (Desert Mode) ----------

export interface ExchangeState {
  vault: string; collateralMint: string; insurance: bigint; adlDeficit: bigint; nMarkets: number;
  desert: boolean; desertSlot: bigint; desertTs: bigint; lastCrankSlot: bigint; desertAfterSlots: bigint;
}

export function decodeExchange(d: Uint8Array): ExchangeState | null {
  if (d.length < 312 || !same(d, DISC.exchange)) return null;
  return {
    collateralMint: key(d, 40), vault: key(d, 72), insurance: i128(d, 168), adlDeficit: i128(d, 216), nMarkets: dv(d).getUint16(232, true),
    desert: d[241] === 1, desertSlot: u64(d, 242), desertTs: dv(d).getBigInt64(250, true), lastCrankSlot: u64(d, 258), desertAfterSlots: u64(d, 266),
  };
}

/** Exchange state plus the current slot, or null before the exchange exists. */
export async function readExchange(): Promise<{ e: ExchangeState; slot: bigint } | null> {
  const [[acc], slot] = await Promise.all([getAccounts([EXCHANGE]), getSlot()]);
  const e = acc ? decodeExchange(acc.data) : null;
  return e ? { e, slot: BigInt(slot) } : null;
}

// ---------- Proof of solvency root ----------

export interface SolvencyRoot {
  root: string; nAccounts: number; liabilities: bigint; vaultBalance: bigint; insurance: bigint; feePool: bigint; adlDeficit: bigint;
  snapshotSlot: bigint; postedSlot: bigint; postedTs: number; publisher: string; seq: bigint;
}

export function decodeSolvencyRoot(d: Uint8Array): SolvencyRoot | null {
  if (d.length < 213 || !same(d, DISC.solvencyRoot)) return null;
  return {
    root: hex(d.subarray(40, 72)), nAccounts: dv(d).getUint32(72, true), liabilities: i128(d, 76), vaultBalance: u64(d, 92),
    insurance: i128(d, 100), feePool: i128(d, 116), adlDeficit: i128(d, 132), snapshotSlot: u64(d, 148), postedSlot: u64(d, 156),
    postedTs: Number(dv(d).getBigInt64(164, true)), publisher: key(d, 172), seq: u64(d, 204),
  };
}

export async function readSolvencyRoot(): Promise<SolvencyRoot | null> {
  const [acc] = await getAccounts([SOLVENCY_ROOT]);
  return acc ? decodeSolvencyRoot(acc.data) : null;
}

/**
 * Collateral held per unit owed, from the posted root: (vault + ADL deficit
 * still to be recovered is not counted) vault balance over margin
 * liabilities, both in base units. null when nothing is owed.
 */
export function coverage(r: SolvencyRoot): number | null {
  return r.liabilities > 0n ? Number(r.vaultBalance) / Number(r.liabilities) : null;
}

// ---------- Liquidation receipts ----------

export interface Receipt {
  sig: string; account: string; owner: string; market: string; slot: bigint; unixTs: number;
  tradingPrice: bigint; referencePrice: bigint; markPrice: bigint; deviationBps: number;
  equityAtTrading: bigint; maintenanceAtTrading: bigint; marginRatioTradingBps: bigint;
  equityAtReference: bigint; maintenanceAtReference: bigint; marginRatioReferenceBps: bigint;
  unhealthyAtTrading: boolean; unhealthyAtReference: boolean; dualFeedRequired: boolean; confirmations: number; required: number;
}

/** Borsh body of the LiquidationReceipt event, after its 8-byte discriminator. */
export function decodeReceipt(d: Uint8Array, sig = ""): Receipt | null {
  if (d.length < 8 + 249 || !same(d, DISC.liquidationReceipt)) return null;
  const b = d.subarray(8);
  return {
    sig, account: key(b, 0), owner: key(b, 32), market: key(b, 64), slot: u64(b, 96), unixTs: Number(dv(b).getBigInt64(104, true)),
    tradingPrice: i128(b, 112), referencePrice: i128(b, 128), markPrice: i128(b, 144), deviationBps: dv(b).getUint32(160, true),
    equityAtTrading: i128(b, 164), maintenanceAtTrading: i128(b, 180), marginRatioTradingBps: u64(b, 196),
    equityAtReference: i128(b, 204), maintenanceAtReference: i128(b, 220), marginRatioReferenceBps: u64(b, 236),
    unhealthyAtTrading: b[244] === 1, unhealthyAtReference: b[245] === 1, dualFeedRequired: b[246] === 1, confirmations: b[247], required: b[248],
  };
}

/** Anchor events are logged as "Program data: <base64>". */
export function receiptsFromLogs(logs: string[], sig: string): Receipt[] {
  const out: Receipt[] = [];
  for (const l of logs) {
    if (!l.startsWith("Program data: ")) continue;
    const bytes = Uint8Array.from(atob(l.slice(14)), (c) => c.charCodeAt(0));
    const r = decodeReceipt(bytes, sig);
    if (r) out.push(r);
  }
  return out;
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const r = await fetch(RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result as T;
}

/** Receipts in one transaction. */
export async function fetchReceipts(sig: string): Promise<Receipt[]> {
  const tx = await rpc<{ meta: { logMessages: string[] | null } | null } | null>("getTransaction", [sig, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
  return tx?.meta?.logMessages ? receiptsFromLogs(tx.meta.logMessages, sig) : [];
}

/** Recent receipts for one margin account: its signatures, then each transaction's logs. */
export async function receiptsForAccount(marginAccount: string, limit = 40): Promise<Receipt[]> {
  const sigs = await rpc<{ signature: string; err: unknown }[]>("getSignaturesForAddress", [marginAccount, { limit, commitment: "confirmed" }]);
  const out: Receipt[] = [];
  for (const s of sigs.filter((x) => !x.err)) out.push(...(await fetchReceipts(s.signature)).filter((r) => r.account === marginAccount));
  return out;
}

/** The plain-language verdict a receipt page leads with. */
export function verdict(r: Receipt): string {
  if (r.unhealthyAtTrading && r.unhealthyAtReference) return "Liquidated only because it was unhealthy at both prices.";
  if (r.unhealthyAtTrading && !r.dualFeedRequired) return "Liquidated because it was unhealthy at the trading price, while the feeds agreed.";
  return "Liquidated after the program's checks passed; see the numbers below.";
}

// ---- Proof of Risk (U12)

/** The risk_verifier program: verifies Groth16 proofs of the Canary Score surface term. */
export const RISK_VERIFIER = "4ot5FPHGWwTvA2T8mt92QSS9152Edv1D7JZusPAGJC81";

export interface RiskProof { sig: string; scoreBps: number; slot: string; time: number | null }

/** The verifier's success log, parsed. Same pattern as client/zk.ts. */
export function parseVerified(logs: string[]): { scoreBps: number; slot: string } | null {
  for (const l of logs) {
    const m = /canary-zk: surface (\d+) bps verified for risk oracle slot (\d+)/.exec(l);
    if (m) return { scoreBps: Number(m[1]), slot: m[2] };
  }
  return null;
}

/** The latest proofs verified on chain, newest first. */
export async function recentProofs(limit = 5): Promise<RiskProof[]> {
  const sigs = await rpc<{ signature: string; err: unknown; blockTime: number | null }[]>("getSignaturesForAddress", [RISK_VERIFIER, { limit, commitment: "confirmed" }]);
  const out: RiskProof[] = [];
  for (const s of sigs.filter((x) => !x.err)) {
    const tx = await rpc<{ meta: { logMessages: string[] | null } | null } | null>("getTransaction", [s.signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
    const v = parseVerified(tx?.meta?.logMessages ?? []);
    if (v) out.push({ sig: s.signature, ...v, time: s.blockTime });
  }
  return out;
}
