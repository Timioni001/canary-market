"use client";

// Wallet state for the app. The wallet stack (web3.js, wallet-adapter and the
// connect modal) is the largest bundle in the app, so it lives in an island
// next to the connect button and mounts once the browser is idle. Pages only
// need to know whether a wallet is connected, which they read from this small
// context; the island reports it.

import dynamic from "next/dynamic";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

interface WalletState {
  connected: boolean;
  /** Base58 address of the connected wallet, or null. */
  address: string | null;
  setAddress: (a: string | null) => void;
}

const Ctx = createContext<WalletState>({ connected: false, address: null, setAddress: () => {} });

export function WalletProviders({ children }: { children: ReactNode }) {
  const [address, setAddress] = useState<string | null>(null);
  return <Ctx.Provider value={{ connected: address !== null, address, setAddress }}>{children}</Ctx.Provider>;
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
