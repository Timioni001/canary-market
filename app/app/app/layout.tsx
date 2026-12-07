import type { Metadata } from "next";
import { Shell } from "@/components/shell";
import { ThemedToaster } from "@/components/toaster";
import { WalletProviders } from "@/components/wallet";
import { AccountProvider } from "@/lib/account";
import { ModeProvider } from "@/lib/mode";

export const metadata: Metadata = { title: "App" };

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <WalletProviders>
      <AccountProvider>
        <ModeProvider>
          <Shell>{children}</Shell>
          <ThemedToaster />
        </ModeProvider>
      </AccountProvider>
    </WalletProviders>
  );
}
