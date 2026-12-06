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
  setConnected: (c: boolean) => void;
}

const Ctx = createContext<WalletState>({ connected: false, setConnected: () => {} });

export function WalletProviders({ children }: { children: ReactNode }) {
  const [connected, setConnected] = useState(false);
  return <Ctx.Provider value={{ connected, setConnected }}>{children}</Ctx.Provider>;
}

/** Whether a wallet is connected. False until the wallet island has loaded. */
export function useWallet() {
  return { connected: useContext(Ctx).connected };
}

/** Reports the adapter's connection state into the light context. */
export function useReportConnected(connected: boolean) {
  const { setConnected } = useContext(Ctx);
  useEffect(() => setConnected(connected), [connected, setConnected]);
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
