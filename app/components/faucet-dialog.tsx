"use client";

// The devnet faucet dialog. Loaded by GetFundsButton the first time it opens,
// so the dialog code stays off the first load of every page.

import { FAUCET_USDC, usd } from "@/lib/account";
import { Turnstile } from "@/components/turnstile";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui-kit/dialog";

export default function FaucetDialog({ open, onOpenChange, busy, onToken }: { open: boolean; onOpenChange: (o: boolean) => void; busy: boolean; onToken: (token: string | null) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Get test funds</DialogTitle>
          <DialogDescription>Sends {usd(FAUCET_USDC)} test USDC and a little devnet SOL for fees to your wallet. Once per wallet per day. Test tokens have no value.</DialogDescription>
        </DialogHeader>
        {open && <Turnstile action="faucet" onToken={onToken} />}
        {busy && <p className="text-sm text-ink-2" aria-live="polite">Sending…</p>}
      </DialogContent>
    </Dialog>
  );
}
