"use client";

// Frictionless start: one button for test funds, then a three-step guide
// (funds, first trade, protection). Works with no wallet in simulation mode.

import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Check, ArrowRight, X } from "lucide-react";
import { FAUCET_USDC, useAccount, useOnboarding, usd } from "@/lib/account";
import { apiPost, faucetLive } from "@/lib/api";
import { useWallet } from "@/components/wallet";
import { Turnstile } from "@/components/turnstile";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui-kit/dialog";

/**
 * Test funds in one tap. With a wallet connected and the devnet faucet live,
 * it sends real devnet SOL and test USDC after a Turnstile check. Otherwise
 * it credits the paper balance used by the simulation.
 */
export function GetFundsButton({ className = "", variant = "ink" }: { className?: string; variant?: "ink" | "line" }) {
  const { fund, account } = useAccount();
  const { address } = useWallet();
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => { if (address) faucetLive().then(setLive); }, [address]);

  function paper() {
    setBusy(true);
    fund();
    toast.success(`${usd(FAUCET_USDC)} test USDC added`, { description: "Paper balance for the simulation. No real funds." });
    setTimeout(() => setBusy(false), 400);
  }

  async function drip(token: string | null) {
    if (!token || !address) return;
    setBusy(true);
    const { status, data } = await apiPost("/faucet", { wallet: address, token });
    setBusy(false);
    setOpen(false);
    if (status === 200 && data.signature) {
      toast.success(`${usd(data.usdc ?? FAUCET_USDC)} test USDC and ${data.sol} SOL sent`, {
        description: "Devnet only. It can take a few seconds to show in your wallet.",
        action: { label: "View", onClick: () => window.open(`https://explorer.solana.com/tx/${data.signature}?cluster=devnet`, "_blank", "noopener") },
      });
    } else {
      toast.error(data.message ?? "The faucet could not send right now.");
    }
  }

  const real = live && address;
  return (
    <>
      <button type="button" onClick={real ? () => setOpen(true) : paper} disabled={busy} className={`${variant === "ink" ? "pill-ink" : "pill-line"} ${className}`}>
        {busy ? "Adding…" : account.funded ? "Get more test funds" : "Get test funds"}
      </button>
      {real && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Get test funds</DialogTitle>
              <DialogDescription>Sends {usd(FAUCET_USDC)} test USDC and a little devnet SOL for fees to your wallet. Once per wallet per day. Test tokens have no value.</DialogDescription>
            </DialogHeader>
            {open && <Turnstile action="faucet" onToken={drip} />}
            {busy && <p className="text-sm text-ink-2" aria-live="polite">Sending…</p>}
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

const DISMISS = "canary.guide.dismissed.v1";

/** The guided first trade. Hides itself once every step is done or the user closes it. */
export function FirstTradeGuide() {
  const { ready, steps, done, next } = useOnboarding();
  const [hidden, setHidden] = useState(() => typeof window !== "undefined" && localStorage.getItem(DISMISS) === "1");
  if (!ready || done || hidden) return null;
  const n = steps.filter((s) => s.done).length;
  return (
    <section aria-labelledby="guide-title" className="card relative mb-6 overflow-hidden p-5 md:p-6">
      <button type="button" onClick={() => { localStorage.setItem(DISMISS, "1"); setHidden(true); }} className="absolute right-3 top-3 grid size-9 place-items-center rounded-full text-ink-3 hover:bg-surface-3 hover:text-ink" aria-label="Hide the getting started guide">
        <X className="size-4" aria-hidden />
      </button>
      <div className="flex flex-wrap items-end justify-between gap-4 pr-8">
        <div>
          <h2 id="guide-title" className="font-display text-xl font-semibold tracking-tight">Try it in three steps</h2>
          <p className="mt-1 text-sm text-ink-2">No wallet needed. Everything runs on test funds.</p>
        </div>
        <div className="font-mono text-xs text-ink-3" aria-live="polite">{n} of 3 done</div>
      </div>
      <ol className="mt-5 grid gap-3 md:grid-cols-3">
        {steps.map((s, i) => {
          const isNext = next?.id === s.id;
          return (
            <li key={s.id} className={`flex items-center gap-3 rounded-2xl border p-4 ${isNext ? "border-ink bg-bg" : "border-line"}`}>
              <span className={`grid size-8 shrink-0 place-items-center rounded-full border text-sm font-semibold ${s.done ? "border-ink bg-ink text-bg" : "border-line-2 text-ink-2"}`} aria-hidden>
                {s.done ? <Check className="size-4" strokeWidth={2.5} /> : i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className={`text-sm font-medium ${s.done ? "text-ink-3 line-through decoration-1" : "text-ink"}`}>{s.label}<span className="sr-only">{s.done ? " (done)" : ""}</span></div>
              </div>
              {isNext && (s.id === "funds"
                ? <GetFundsButton className="!h-9 !px-4" />
                : <Link href={s.href} className="pill-ink !h-9 !px-4">Go <ArrowRight className="size-4" aria-hidden /></Link>)}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Compact balance read-out for the top bar. */
export function BalancePill() {
  const { account, ready } = useAccount();
  if (!ready || !account.funded) return null;
  return (
    <Link href="/app/portfolio" className="hidden h-10 items-center rounded-full border border-line px-3.5 font-mono text-xs text-ink-2 hover:border-line-2 hover:text-ink md:inline-flex" title="Paper balance (test USDC)">
      {usd(account.usdc)}
    </Link>
  );
}
