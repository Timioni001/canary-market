import type { Metadata } from "next";
import { Shell } from "@/components/shell";
import { WalletProviders } from "@/components/wallet";

export const metadata: Metadata = { title: "App" };

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <WalletProviders>
      <Shell>{children}</Shell>
    </WalletProviders>
  );
}
