/**
 * RPC helpers for a runtime without long-lived sockets: confirm transactions
 * by polling, and share one recent blockhash across transactions to save
 * calls on a free RPC plan.
 */
import type { Connection } from "@solana/web3.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Confirm by polling getSignatureStatuses: no WebSocket subscription. */
export function pollingConfirm(c: Connection, everyMs = 1_500) {
  return async (strategy: any, commitment: any = "confirmed") => {
    const sig: string = typeof strategy === "string" ? strategy : strategy.signature;
    const last: number | undefined = typeof strategy === "string" ? undefined : strategy.lastValidBlockHeight;
    for (let i = 0; i < 60; i++) {
      const { value } = await c.getSignatureStatuses([sig]);
      const s = value[0];
      if (s?.err) return { context: { slot: s.slot }, value: { err: s.err } };
      if (s && (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized" || (commitment === "processed" && s.confirmationStatus === "processed"))) {
        return { context: { slot: s.slot }, value: { err: null } };
      }
      if (last !== undefined && i % 8 === 7 && (await c.getBlockHeight("confirmed")) > last) throw new Error(`blockhash expired for ${sig}`);
      await new Promise((r) => setTimeout(r, everyMs));
    }
    throw new Error(`not confirmed: ${sig}`);
  };
}

/** Reuse a blockhash for up to `ttlMs`: one RPC call instead of one per transaction. */
export function cachedBlockhash(c: Connection, ttlMs = 10_000) {
  const orig = c.getLatestBlockhash.bind(c);
  let cache: { at: number; v: Awaited<ReturnType<Connection["getLatestBlockhash"]>> } | null = null;
  return async (..._args: any[]) => {
    if (!cache || Date.now() - cache.at > ttlMs) cache = { at: Date.now(), v: await orig("confirmed") };
    return cache.v;
  };
}
