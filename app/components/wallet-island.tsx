"use client";

// Loaded lazily by WalletButton. Wallet Standard wallets (Phantom, Solflare,
// Backpack...) register themselves, so no adapters are listed here.

import { useEffect, useMemo } from "react";
import { ConnectionProvider, WalletProvider, useConnection, useWallet } from "@solana/wallet-adapter-react";
import { BaseWalletMultiButton, WalletModalProvider, useWalletModal } from "@solana/wallet-adapter-react-ui";
import { clusterApiUrl, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { useReportConnected, useReportSender, type Send } from "./wallet";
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
  const { connected, publicKey, sendTransaction } = useWallet();
  const { connection } = useConnection();
  useReportConnected(connected && publicKey ? publicKey.toBase58() : null);
  // Pages build instructions locally; the wallet signs and this sends them.
  const send = useMemo<Send | null>(() => {
    if (!connected || !publicKey) return null;
    return async (ixs) => {
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
      const tx = new Transaction({ feePayer: publicKey, blockhash, lastValidBlockHeight }).add(...(ixs as TransactionInstruction[]));
      const signature = await sendTransaction(tx, connection);
      const res = await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
      if (res.value.err) throw new Error(`Transaction failed: ${JSON.stringify(res.value.err)}`);
      return signature;
    };
  }, [connected, publicKey, connection, sendTransaction]);
  useReportSender(send);
  return null;
}

/** Opens the wallet picker once, when the visitor clicked Connect before the island loaded. */
function OpenOnMount() {
  const { setVisible } = useWalletModal();
  const { connected } = useWallet();
  useEffect(() => { if (!connected) setVisible(true); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

export default function WalletIsland({ openOnMount = false }: { openOnMount?: boolean }) {
  const endpoint = process.env.NEXT_PUBLIC_RPC_URL || clusterApiUrl("devnet");
  const wallets = useMemo(() => [], []);
  return (
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>
          <Bridge />
          {openOnMount && <OpenOnMount />}
          <BaseWalletMultiButton labels={LABELS} />
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
