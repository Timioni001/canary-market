"use client";

// Wallet state for the app. The wallet stack (web3.js, wallet-adapter and the
// connect modal) is the largest bundle in the app, so it lives in an island
// next to the connect button and mounts once the browser is idle. Pages only
// need to know whether a wallet is connected, which they read from this small
// context; the island reports it.

import dynamic from "next/dynamic";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

/**
 * Signs and sends instructions built on the page (web3.js
 * TransactionInstruction objects) with the connected wallet, and returns the
 * confirmed signature. Typed loosely so this light module needs no web3.js.
 */
export type Send = (instructions: unknown[]) => Promise<string>;

interface WalletState {
  connected: boolean;
  /** Base58 address of the connected wallet, or null. */
  address: string | null;
  setAddress: (a: string | null) => void;
  send: Send | null;
  setSend: (s: Send | null) => void;
}

const Ctx = createContext<WalletState>({ connected: false, address: null, setAddress: () => {}, send: null, setSend: () => {} });

export function WalletProviders({ children }: { children: ReactNode }) {
  const [address, setAddress] = useState<string | null>(null);
  const [send, setSendState] = useState<Send | null>(null);
  // A function in state must be set through an updater.
  const setSend = useCallback((s: Send | null) => setSendState(() => s), []);
  return <Ctx.Provider value={{ connected: address !== null, address, setAddress, send, setSend }}>{children}</Ctx.Provider>;
}

/** The connected wallet's signer, or null when no wallet is connected. */
export function useSend(): Send | null {
  return useContext(Ctx).send;
}

/** The wallet island registers its signer here. */
export function useReportSender(send: Send | null) {
  const { setSend } = useContext(Ctx);
  useEffect(() => setSend(send), [send, setSend]);
}

/** Whether a wallet is connected, and its address. Disconnected until the wallet island has loaded. */
export function useWallet() {
  const { connected, address } = useContext(Ctx);
  return { connected, address };
}

/** Reports the adapter's connected address into the light context. */
export function useReportConnected(address: string | null) {
  const { setAddress } = useContext(Ctx);
  useEffect(() => setAddress(address), [address, setAddress]);
}

// Same size as the connect button, so the header never shifts when it arrives.
const Placeholder = () => <span className="inline-block h-10 w-[126px] rounded-full border border-line" aria-hidden />;

const Island = dynamic(() => import("./wallet-island"), { ssr: false, loading: Placeholder });

export function WalletButton() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
    if (w.requestIdleCallback) w.requestIdleCallback(() => setReady(true), { timeout: 2500 });
    else { const t = setTimeout(() => setReady(true), 1200); return () => clearTimeout(t); }
  }, []);
  return ready ? <Island /> : <Placeholder />;
}
