"use client";

// Confirm step shared by every order form: a plain payout line, a risk
// disclosure shown at the first trade only, and a toast with the outcome.

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui-kit/dialog";
import { INDEXER_URL } from "@/lib/indexer";

const KEY = "canary.riskAccepted.v1";

export function ConfirmButton({ label, payout, disabled, onConfirm, onPreview, className = "" }: { label: string; payout: ReactNode; disabled?: boolean; onConfirm?: () => Promise<string | void>; onPreview?: () => void; className?: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      if (!onConfirm || !INDEXER_URL) {
        onPreview?.();
        toast.info("Preview only", { description: "The programs are not deployed to devnet yet, so nothing was sent. Your wallet was not charged." });
      } else {
        const sig = await onConfirm();
        toast.success("Submitted", { description: sig ? `Transaction ${sig.slice(0, 8)}...` : undefined });
      }
    } catch (e) {
      toast.error("Transaction failed", { description: `${String(e).slice(0, 140)}. Check your balance and try again.` });
    } finally {
      setBusy(false);
    }
  }

  function start() {
    if (typeof window !== "undefined" && localStorage.getItem(KEY)) submit();
    else setOpen(true);
  }

  return (
    <>
      <div className="rounded-xl border border-line bg-surface-2 p-3 text-sm leading-relaxed" aria-live="polite">{payout}</div>
      <button type="button" className={`pill-canary mt-3 h-12 w-full ${className}`} disabled={disabled || busy} onClick={start}>
        {busy ? "Submitting..." : label}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Before your first trade</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-2 text-sm leading-relaxed text-ink-2">
                <p>Perpetuals and canaries can lose all the money you put in. Leverage makes losses faster.</p>
                <p>Limits change with feed risk. Max leverage can drop while you hold a position, which can raise your margin requirement.</p>
                <p>Canaries settle on an independent reference price. A canary can settle void at 0.50 per share if the reference has a data gap.</p>
                <p>This runs on Solana devnet with test tokens. No real funds.</p>
              </div>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button type="button" className="pill-line" onClick={() => setOpen(false)}>Cancel</button>
            <button type="button" className="pill-canary" onClick={() => { localStorage.setItem(KEY, "1"); setOpen(false); submit(); }}>I understand, continue</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
