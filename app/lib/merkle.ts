/**
 * Proof of solvency tree (U4). The keeper hashes every margin account's
 * equity and every protection vault position into a Merkle tree and posts
 * the root on chain (perp_engine::post_solvency_root) with the total of all
 * liabilities. Anyone can rebuild the root from the published leaves and
 * check that their own balance is in it.
 *
 *   leaf = sha256(0x00 | kind u8 | account 32 | owner 32 | amount i128 LE)
 *   node = sha256(0x01 | left | right)
 *
 * Leaves are sorted by (kind, account). An odd node at the end of a level
 * moves up unchanged, so no leaf is ever counted twice. The 0x00 and 0x01
 * prefixes keep a leaf from being passed off as an inner node.
 *
 * This file is copied byte for byte to app/lib/merkle.ts (a test checks).
 * It uses WebCrypto only, so it runs in Node and in the browser.
 */

export const LEAF_MARGIN = 0;
export const LEAF_VAULT = 1;

export interface Leaf {
  /** LEAF_MARGIN or LEAF_VAULT. */
  kind: number;
  /** Base58 address of the margin account or the vault LP position. */
  account: string;
  /** Base58 address of the owner wallet. */
  owner: string;
  /** Balance in collateral base units (6 decimals). Negative equity stays negative. */
  amount: bigint;
}

export interface ProofStep { hash: string; right: boolean }

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58Decode(s: string): Uint8Array {
  let n = 0n;
  for (const c of s) {
    const d = ALPHABET.indexOf(c);
    if (d < 0) throw new Error("bad base58");
    n = n * 58n + BigInt(d);
  }
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) { out[i] = Number(n & 0xffn); n >>= 8n; }
  if (n !== 0n) throw new Error("not 32 bytes");
  return out;
}

export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export function fromHex(h: string): Uint8Array {
  const s = h.replace(/^0x/, "");
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function sha256(parts: Uint8Array[]): Promise<Uint8Array> {
  const len = parts.reduce((a, p) => a + p.length, 0);
  const buf = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { buf.set(p, o); o += p.length; }
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", buf));
}

function i128le(v: bigint): Uint8Array {
  const out = new Uint8Array(16);
  let x = BigInt.asUintN(128, v);
  for (let i = 0; i < 16; i++) { out[i] = Number(x & 0xffn); x >>= 8n; }
  return out;
}

export const leafHash = (l: Leaf) =>
  sha256([new Uint8Array([0x00, l.kind]), base58Decode(l.account), base58Decode(l.owner), i128le(l.amount)]);
const nodeHash = (a: Uint8Array, b: Uint8Array) => sha256([new Uint8Array([0x01]), a, b]);

export function sortLeaves(leaves: Leaf[]): Leaf[] {
  return [...leaves].sort((a, b) => a.kind - b.kind || toHex(base58Decode(a.account)).localeCompare(toHex(base58Decode(b.account))));
}

/** Every level, leaves first. */
async function levels(leaves: Leaf[]): Promise<Uint8Array[][]> {
  const out: Uint8Array[][] = [await Promise.all(sortLeaves(leaves).map(leafHash))];
  while (out[out.length - 1].length > 1) {
    const cur = out[out.length - 1], next: Uint8Array[] = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? await nodeHash(cur[i], cur[i + 1]) : cur[i]);
    out.push(next);
  }
  return out;
}

export interface Tree {
  /** 32-byte root as hex; all zeros for an empty tree. */
  root: string;
  leaves: Leaf[];
  /** Sum of positive amounts: what the exchange owes. */
  liabilities: bigint;
}

export async function buildTree(leaves: Leaf[]): Promise<Tree> {
  const sorted = sortLeaves(leaves);
  const lv = await levels(sorted);
  const root = lv[0].length === 0 ? new Uint8Array(32) : lv[lv.length - 1][0];
  return { root: toHex(root), leaves: sorted, liabilities: sorted.reduce((a, l) => a + (l.amount > 0n ? l.amount : 0n), 0n) };
}

/** Sibling path for the leaf at `index` in sorted order. */
export async function proof(leaves: Leaf[], index: number): Promise<ProofStep[]> {
  const lv = await levels(leaves);
  const out: ProofStep[] = [];
  let i = index;
  for (let d = 0; d < lv.length - 1; d++) {
    const sib = i ^ 1;
    if (sib < lv[d].length) out.push({ hash: toHex(lv[d][sib]), right: sib > i });
    i >>= 1;
  }
  return out;
}

export async function verify(leaf: Leaf, path: ProofStep[], rootHex: string): Promise<boolean> {
  let h = await leafHash(leaf);
  for (const s of path) h = s.right ? await nodeHash(h, fromHex(s.hash)) : await nodeHash(fromHex(s.hash), h);
  return toHex(h) === rootHex.replace(/^0x/, "").toLowerCase();
}
