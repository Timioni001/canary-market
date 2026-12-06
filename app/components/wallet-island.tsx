"use client";

// Loaded lazily by WalletButton. Wallet Standard wallets (Phantom, Solflare,
// Backpack...) register themselves, so no adapters are listed here.

import { useMemo } from "react";
import { ConnectionProvider, WalletProvider, useWallet } from "@solana/wallet-adapter-react";
import { BaseWalletMultiButton, WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import { clusterApiUrl } from "@solana/web3.js";
import { useReportConnected } from "./wallet";
import "./wallet-adapter.css";

// Plain labels in place of the adapter's defaults ("Select Wallet").
const LABELS = {
  "change-wallet": "Change wallet",
  connecting: "Connecting…",
  "copy-address": "Copy address",
  copied: "Copied",
  disconnect: "Disconnect",
  "has-wallet": "Connect",
  "no-wallet": "Connect wallet",
} as const;

function Bridge() {
  const { connected, publicKey } = useWallet();
  useReportConnected(connected && publicKey ? publicKey.toBase58() : null);
  return null;
}

export default function WalletIsland() {
  const endpoint = process.env.NEXT_PUBLIC_RPC_URL || clusterApiUrl("devnet");
  const wallets = useMemo(() => [], []);
  return (
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>
          <Bridge />
          <BaseWalletMultiButton labels={LABELS} />
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
