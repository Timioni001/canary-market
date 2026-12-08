"use client";

// Simple Mode (U5): one screen, three taps. The market is already picked,
// so: long or short, a size, then open. Canary Shield is on by default: it
// buys the canary basket that covers most of the loss if the feed breaks,
// priced by the same optimizer as the Protect page.

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ShieldCheck } from "lucide-react";
import type { MarketView } from "@/lib/live";
import { useAccount } from "@/lib/account";
import { THRESHOLDS } from "@/lib/replay";
import { money, optimizeHedge, perpLossCurve } from "@/lib/math";
import { priceDecimals } from "@/lib/format";
import { useQuery } from "@tanstack/react-query";
import { INDEXER_URL, type LiveDoc } from "@/lib/indexer";
import { explorerTx } from "@/lib/chain";
import { MarketPicker } from "./market-picker";
import { StateBadge } from "./ui";
import { useSend, useWallet } from "./wallet";
import { GetFundsButton } from "./onboarding";
import { PriceChart } from "./price-chart";

const SIZES = [100, 500, 1_000, 5_000];
/** Simple Mode keeps leverage low and fixed, inside the live limit. */
const SIMPLE_LEV = 3;
const SHIELD_COVER = 0.8;
const SHIELD_HORIZON = 1; // 1 hour
const DRIFTS = [0, 200, 500, 750, 1000, 2000];

export function SimpleTrade({ m }: { m: MarketView }) {
  const { open, protect, account, ready } = useAccount();
  const [side, setSide] = useState<"long" | "short">("long");
  const [size, setSize] = useState(500);
  const [shield, setShield] = useState(true);
  const lev = Math.min(SIMPLE_LEV, m.now.max_leverage);
  const margin = (size / lev) * m.now.margin_mult;
  const mark = m.now.trading * m.scale;

  const cover = useMemo(() => {
    const offers = THRESHOLDS.map((th, i) => ({ thresholdBps: th, price: Math.max(0.002, m.now.surface[i * 3 + SHIELD_HORIZON]) }));
    const plan = optimizeHedge(perpLossCurve(size, margin, 0.03, 0.01, DRIFTS), offers, SHIELD_COVER, 2000);
    return { cost: plan.cost, maxPay: plan.shares.reduce((a, b) => a + b, 0) };
  }, [m.now.surface, size, margin]);

  // With a wallet connected and this market live on devnet, the order goes on chain.
  const send = useSend();
  const { address } = useWallet();
  const live = useQuery({ queryKey: ["live"], enabled: !!INDEXER_URL && !!send, queryFn: async () => (await fetch(`${INDEXER_URL}/live`)).json() as Promise<LiveDoc> });
  const chainMarket = send && address ? live.data?.markets?.find((x) => x.symbol === m.symbol)?.key ?? null : null;
  const [busy, setBusy] = useState(false);

  const blocked = m.now.reduce_only;
  const goChain = async () => {
    if (!send || !address || !chainMarket) return;
    setBusy(true);
    try {
      const { PublicKey } = await import("@solana/web3.js");
      const { planOpen } = await import("@/lib/onchain");
      const plan = await planOpen({ owner: new PublicKey(address), market: new PublicKey(chainMarket), side, notional: size, leverage: lev });
      const sig = await send(plan.ixs);
      toast.success(`${side === "long" ? "Long" : "Short"} sent on devnet`, {
        description: `${money(size)} ${m.symbol}${plan.deposit > 0 ? `, ${money(plan.deposit, 0)} test USDC deposited` : ""}. Fills that rest on the book settle on the next keeper crank.`,
        action: { label: "View", onClick: () => window.open(explorerTx(sig), "_blank", "noopener") },
      });
    } catch (e) {
      toast.error("Order not sent", { description: String((e as Error).message ?? e).slice(0, 200) });
    } finally {
      setBusy(false);
    }
  };
  const go = () => {
    if (chainMarket) { void goChain(); return; }
    const r = open({ market: m.symbol, side, size, entry: mark, lev });
    if (!r.ok) { toast.error("Could not open", { description: r.reason }); return; }
    if (shield && cover.cost > 0) {
      const p = protect({ market: m.symbol, cost: cover.cost, maxPayout: cover.maxPay, cover: SHIELD_COVER, window: "1 hour" });
      if (!p.ok) toast.message("Opened without Canary Shield", { description: p.reason });
    }
    toast.success(`Paper ${side} opened`, { description: `${money(size)} ${m.symbol} at ${lev.toFixed(1)}x${shield ? " with Canary Shield" : ""}. Simulation: nothing was sent on-chain.` });
  };

  return (
    <div className="mx-auto grid max-w-6xl gap-6 lg:grid-cols-[minmax(0,1fr)_28rem] lg:items-start lg:gap-10">
    <PriceChart m={m} badge={false} height={400} className="order-2 lg:order-1" />
    <div className="order-1 mx-auto w-full max-w-md lg:order-2">
      <div className="mb-5 flex items-center justify-between gap-3">
        <MarketPicker current={m.symbol} />
        <StateBadge state={m.now.state} live />
      </div>
      <p className="font-display text-5xl font-semibold tracking-tight num">${mark >= 100 ? mark.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : mark.toFixed(priceDecimals(mark))}</p>
      <p className="mt-1 text-sm text-ink-3">{m.symbol} mark price</p>

      <div className="mt-6 grid grid-cols-2 gap-2" role="group" aria-label="Direction">
        {(["long", "short"] as const).map((s) => (
          <button key={s} type="button" onClick={() => setSide(s)} aria-pressed={side === s}
            className={`h-14 rounded-2xl text-base font-semibold capitalize transition-colors ${side === s ? (s === "long" ? "bg-ok text-bg" : "bg-err text-bg") : "bg-surface-2 text-ink-2 hover:text-ink"}`}>
            {s === "long" ? "Long (price up)" : "Short (price down)"}
          </button>
        ))}
      </div>

      <div className="mt-4 grid grid-cols-4 gap-2" role="group" aria-label="Size">
        {SIZES.map((v) => (
          <button key={v} type="button" onClick={() => setSize(v)} aria-pressed={size === v}
            className={`h-12 rounded-2xl font-mono text-sm transition-colors ${size === v ? "bg-ink text-bg" : "bg-surface-2 text-ink-2 hover:text-ink"}`}>
            ${v.toLocaleString("en-US")}
          </button>
        ))}
      </div>

      <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-2xl border border-line p-4">
        <input type="checkbox" checked={shield && !chainMarket} disabled={!!chainMarket} onChange={(e) => setShield(e.target.checked)} className="mt-1 accent-[var(--color-ink)]" />
        <span className="min-w-0 text-sm">
          <span className="flex items-center gap-1.5 font-medium"><ShieldCheck className="size-4" aria-hidden /> Canary Shield</span>
          <span className="mt-1 block text-ink-2">
            {chainMarket
              ? <>On devnet, Shield is bought from the Protect page while this hour&apos;s Signals are open.</>
              : cover.cost > 0
              ? <>Pays up to {money(cover.maxPay, 0)} if the {m.symbol} feed breaks within an hour. Costs {money(cover.cost, 2)} once.</>
              : <>Nothing to cover at this size.</>}
          </span>
        </span>
      </label>

      <button type="button" onClick={go} disabled={blocked || busy} className="pill-ink mt-5 h-14 w-full text-base">
        {blocked ? "Market is reduce-only" : busy ? "Sending…" : `Open ${side} · ${money(size)}`}
      </button>
      <p className="mt-3 text-center text-xs text-ink-3">
        {lev.toFixed(1)}x leverage, {money(margin)} margin{!chainMarket && shield && cover.cost > 0 ? ` + ${money(cover.cost)} shield` : ""}. {chainMarket ? "Real order on devnet with test USDC from your wallet." : "Paper trade with test USDC."}
      </p>
      {ready && !account.funded && (
        <div className="mt-4 flex items-center justify-center gap-3 text-sm text-ink-2">
          <span>New here? Start with free test funds.</span>
          <GetFundsButton variant="line" className="!h-9 !px-4" />
        </div>
      )}
    </div>
    </div>
  );
}
