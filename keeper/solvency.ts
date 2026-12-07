/**
 * Leaves for the proof of solvency tree (U4), from chain state.
 *
 * Margin leaves carry each account's equity (collateral plus unrealized PnL
 * and funding, at the current marks), in collateral base units. Vault leaves
 * carry each LP position's value across both tranches. The root covers
 * both, so every user and LP can find their balance. The liabilities posted
 * on chain count margin equity only, because the collateral side recorded on
 * chain is the perp vault; each protection vault holds its LPs' money in its
 * own token account.
 */
import { LEAF_MARGIN, LEAF_VAULT, type Leaf } from "../client/merkle.ts";

/** Fp (1e12) to 6-decimal base units, rounding toward zero. */
export const FP_PER_UNIT = 1_000_000n;

export interface MarginIn { account: string; owner: string; equityFp: bigint }
export interface VaultIn { key: string; seniorValue: bigint; juniorValue: bigint; seniorShares: bigint; juniorShares: bigint }
export interface LpIn { account: string; owner: string; vault: string; seniorShares: bigint; juniorShares: bigint }

const share = (shares: bigint, value: bigint, total: bigint) => (total > 0n ? (shares * value) / total : 0n);

export function solvencyLeaves(margins: MarginIn[], vaults: VaultIn[], lps: LpIn[]): { leaves: Leaf[]; marginLiabilities: bigint } {
  const leaves: Leaf[] = [];
  let marginLiabilities = 0n;
  for (const m of margins) {
    const amount = m.equityFp / FP_PER_UNIT;
    leaves.push({ kind: LEAF_MARGIN, account: m.account, owner: m.owner, amount });
    if (amount > 0n) marginLiabilities += amount;
  }
  const byKey = new Map(vaults.map((v) => [v.key, v]));
  for (const lp of lps) {
    const v = byKey.get(lp.vault);
    if (!v) continue;
    const valueFp = share(lp.seniorShares, v.seniorValue, v.seniorShares) + share(lp.juniorShares, v.juniorValue, v.juniorShares);
    leaves.push({ kind: LEAF_VAULT, account: lp.account, owner: lp.owner, amount: valueFp / FP_PER_UNIT });
  }
  return { leaves, marginLiabilities };
}
