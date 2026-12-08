"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { SOURCES } from "@/lib/site";

// From the simulator's "Demo: 7% feed drift" replay (public/replays/demo-drift.json),
// the same run on the replay page. Instinct off, then on.
const STEPS = {
  off: [
    { title: "The feed moves", value: "7%", text: "The trading feed drifts away from the real price." },
    { title: "Margin checks fail", value: "20x", text: "Leverage stays at the maximum. Accounts look underwater at a price that never traded." },
    { title: "Liquidations cascade", value: "108", text: "Accounts liquidated while healthy at the real price, out of 128." },
    { title: "The vault takes the loss", value: "$113,543", text: "Vault drawdown, paid by the people who provide liquidity." },
  ],
  on: [
    { title: "The score rises", value: "Halted", text: "Signal odds climb before the drift lands, so the score reaches its top state." },
    { title: "Limits tighten", value: "1.75x", text: "Max leverage steps down from 20x. New risk stops while the feed is in doubt." },
    { title: "Healthy positions survive", value: "0", text: "False liquidations. Accounts healthy at the reference price stay open." },
    { title: "Canary Shield pays out", value: "$77,507", text: "Paid to the trader ($16,000) and the vault ($61,507). Drawdown falls to $52,220." },
  ],
} as const;

const STAT = SOURCES.find((s) => s.id === "skh-potato")!;

export function ProblemTimeline() {
  const [mode, setMode] = useState<"off" | "on">("off");
  const steps = STEPS[mode];
  return (
    <section id="problem" className="scroll-mt-20 border-t border-line" aria-labelledby="problem-h">
      <div className="mx-auto max-w-[1200px] px-5 py-20 md:py-24">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <h2 id="problem-h" className="max-w-2xl font-display text-3xl font-semibold tracking-[-0.03em] md:text-5xl">One bad price.<br /><span className="text-ink-3">Hundreds of liquidations.</span></h2>
          <div className="seg" role="group" aria-label="Show the incident">
            <button type="button" aria-pressed={mode === "off"} onClick={() => setMode("off")}>Without Instinct</button>
            <button type="button" aria-pressed={mode === "on"} onClick={() => setMode("on")}>With Instinct</button>
          </div>
        </div>

        <ol key={mode} className="relative mt-12 grid gap-8 md:grid-cols-4 md:gap-6 animate-in fade-in-0 duration-300 motion-reduce:animate-none" aria-label={mode === "off" ? "The incident without Instinct" : "The same incident with Instinct"} aria-live="polite">
          <span className="absolute left-[15px] top-4 bottom-4 w-px bg-line md:left-4 md:right-4 md:top-[15px] md:bottom-auto md:h-px md:w-auto" aria-hidden />
          {steps.map((s, i) => (
            <li key={s.title} className="relative pl-12 md:pl-0">
              <span className={`absolute left-0 top-0 grid size-8 place-items-center rounded-full font-mono text-xs md:relative ${mode === "on" || i === 0 ? "border border-line-2 bg-bg text-ink-2" : "bg-ink text-bg"}`}>{i + 1}</span>
              <h3 className="text-[15px] font-medium md:mt-5">{s.title}</h3>
              <p className="mt-2 font-display text-4xl font-semibold tracking-tight num">{s.value}</p>
              <p className="mt-2 text-sm leading-relaxed text-ink-2">{s.text}</p>
            </li>
          ))}
        </ol>

        <div className="mt-12 flex flex-wrap items-baseline justify-between gap-4 border-t border-line pt-6">
          <p className="max-w-2xl text-sm leading-relaxed text-ink-2">
            <span className="font-display text-2xl font-semibold text-ink">960 accounts</span> were liquidated after one bad equity print on a live perp venue in July 2026.{" "}
            <a href={STAT.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-xs text-ink-3 underline hover:text-ink">{STAT.publisher}, {STAT.date} <ArrowUpRight className="size-3" aria-hidden /></a>
          </p>
          <Link href="/protocol#replay" className="text-sm text-ink-2 underline hover:text-ink">Simulator numbers. See every replay</Link>
        </div>
      </div>
    </section>
  );
}
