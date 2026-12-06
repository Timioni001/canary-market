import type { Metadata } from "next";
import { Shell } from "@/components/shell";
import { ThemedToaster } from "@/components/toaster";
import { WalletProviders } from "@/components/wallet";
import { AccountProvider } from "@/lib/account";

export const metadata: Metadata = { title: "App" };

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <WalletProviders>
      <AccountProvider>
        <Shell>{children}</Shell>
        <ThemedToaster />
      </AccountProvider>
    </WalletProviders>
  );
}
