"use client";

// Loaded lazily by WalletButton. Wallet Standard wallets (Phantom, Solflare,
// Backpack...) register themselves, so no adapters are listed here.

import { useMemo } from "react";
import { ConnectionProvider, WalletProvider, useWallet } from "@solana/wallet-adapter-react";
import { WalletModalProvider, WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { clusterApiUrl } from "@solana/web3.js";
import { useReportConnected } from "./wallet";
import "@solana/wallet-adapter-react-ui/styles.css";

function Bridge() {
  useReportConnected(useWallet().connected);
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
          <WalletMultiButton />
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
