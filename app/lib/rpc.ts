// Minimal Solana JSON-RPC over fetch. The status page uses it to check devnet
// directly, so it needs none of web3.js (the largest bundle in the app).

export const RPC_URL = process.env.NEXT_PUBLIC_RPC_URL || "https://api.devnet.solana.com";

async function call<T>(method: string, params: unknown[] = []): Promise<T> {
  const r = await fetch(RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  if (!r.ok) throw new Error(`${method}: HTTP ${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result as T;
}

export async function getSlot(): Promise<number> {
  return call<number>("getSlot", [{ commitment: "confirmed" }]);
}

export interface RawAccount { owner: string; executable: boolean; lamports: number; data: Uint8Array }

export async function getAccounts(keys: string[]): Promise<(RawAccount | null)[]> {
  const res = await call<{ value: ({ owner: string; executable: boolean; lamports: number; data: [string, string] } | null)[] }>("getMultipleAccounts", [keys, { encoding: "base64", commitment: "confirmed" }]);
  return res.value.map((a) => (a ? { owner: a.owner, executable: a.executable, lamports: a.lamports, data: Uint8Array.from(atob(a.data[0]), (c) => c.charCodeAt(0)) } : null));
}

/** Pyth PriceUpdateV2 (pyth-solana-receiver): feed id, price, confidence and publish time. */
export function parsePythPriceUpdate(d: Uint8Array): { feedId: string; price: number; conf: number; publishTime: number } | null {
  try {
    const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
    let o = 8 + 32; // discriminator, write authority
    o += d[o] === 0 ? 2 : 1; // VerificationLevel: Partial { num_signatures: u8 } or Full
    const feedId = Array.from(d.subarray(o, o + 32), (b) => b.toString(16).padStart(2, "0")).join(""); o += 32;
    const price = Number(v.getBigInt64(o, true)); o += 8;
    const conf = Number(v.getBigUint64(o, true)); o += 8;
    const expo = v.getInt32(o, true); o += 4;
    const publishTime = Number(v.getBigInt64(o, true));
    const k = 10 ** expo;
    return { feedId, price: price * k, conf: conf * k, publishTime };
  } catch {
    return null;
  }
}
