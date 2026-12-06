"use client";

// Confirm step shared by every order form: a plain payout line, a risk
// disclosure shown at the first trade only, and a toast with the outcome.

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui-kit/dialog";
import { INDEXER_URL } from "@/lib/indexer";
import type { Result } from "@/lib/account";

const KEY = "canary.riskAccepted.v1";

export interface Done {
  title: string;
  description?: string;
  /** A follow-up step, such as "Protect it" after a first trade. */
  next?: { label: string; href: string };
}

export function ConfirmButton({ label, payout, disabled, onConfirm, onPreview, done, className = "" }: {
  label: string;
  payout: ReactNode;
  disabled?: boolean;
  /** Sends the real transaction. Used once the app reads live devnet programs. */
  onConfirm?: () => Promise<string | void>;
  /** Records a paper order in simulation mode. */
  onPreview?: () => Result | void;
  done?: Done;
  className?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      if (!onConfirm || !INDEXER_URL) {
        const r = onPreview?.();
        if (r && !r.ok) {
          toast.error("Not enough test USDC", { description: r.reason, action: { label: "Get funds", onClick: () => router.push("/app/portfolio") } });
          return;
        }
        toast.success(done?.title ?? "Paper order placed", {
          description: done?.description ?? "Simulation: nothing was sent on-chain.",
          action: done?.next ? { label: done.next.label, onClick: () => router.push(done.next!.href) } : undefined,
        });
      } else {
        const sig = await onConfirm();
        toast.success("Submitted", { description: sig ? `Transaction ${sig.slice(0, 8)}…` : undefined });
      }
    } catch (e) {
      toast.error("Transaction failed", { description: `${String(e).slice(0, 140)}. Check your balance and try again.` });
    } finally {
      setBusy(false);
    }
  }

  function start() {
    if (typeof window !== "undefined" && localStorage.getItem(KEY)) void submit();
    else setOpen(true);
  }

  return (
    <>
      <div className="rounded-xl border border-line bg-surface-2 p-3 text-sm leading-relaxed" aria-live="polite">{payout}</div>
      <button type="button" className={`pill-ink mt-3 h-12 w-full ${className}`} disabled={disabled || busy} onClick={start}>
        {busy ? "Submitting…" : label}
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
            <button type="button" className="pill-ink" onClick={() => { localStorage.setItem(KEY, "1"); setOpen(false); void submit(); }}>I understand, continue</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
