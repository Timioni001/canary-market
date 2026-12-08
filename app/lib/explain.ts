// Plain-English explanations of the risk engine's current decisions.

import { STATES, THRESHOLDS, HORIZONS, horizonLabel, thresholdLabel, type Sample } from "./replay";

export function hottest(s: Sample): { k: number; p: number; label: string } {
  let k = 0;
  s.surface.forEach((p, i) => {
    if (p > s.surface[k]) k = i;
  });
  const th = THRESHOLDS[Math.floor(k / 3)], h = HORIZONS[k % 3];
  return { k, p: s.surface[k], label: `${thresholdLabel(th)} drift within ${horizonLabel(h)}` };
}

export function explain(now: Sample): string[] {
  const out: string[] = [];
  const hot = hottest(now);
  const state = STATES[now.state];
  out.push(`The market is ${state}. Instinct puts the Canary Score at ${Math.round(now.ema * 100)} (raw ${Math.round(now.score * 100)}).`);
  if (hot.p > 0.2) out.push(`Signals price a ${Math.round(hot.p * 100)}% chance of a ${hot.label}, weighted by how much liquidity backs that read.`);
  else out.push(`Signals are quiet: the highest is ${Math.round(hot.p * 100)}% for a ${hot.label}.`);
  if (Math.abs(now.deviation_bps) > 50) out.push(`The trading feed is ${Math.abs(now.deviation_bps / 100).toFixed(2)}% ${now.deviation_bps > 0 ? "above" : "below"} the independent reference.`);
  if (now.max_leverage < 19.9) out.push(`Reflexes cap max leverage at ${now.max_leverage.toFixed(1)}x. They tighten up to 4x per window and loosen by at most 1x per window, so a single spike can't whipsaw you.`);
  if (now.margin_mult > 1.001) out.push(`Margin requirements are ${now.margin_mult.toFixed(2)}x normal.`);
  if (now.reduce_only) out.push("The market is reduce-only: you can close or shrink positions but not open new risk.");
  if (now.state >= 2 || Math.abs(now.deviation_bps) > 200) out.push("A position is liquidated only if it is underwater at both the trading feed and the independent reference, so a drift on the feed alone can't liquidate you.");
  return out;
}

/** One plain sentence on the most recent limit change in a history, or null. */
export function whyChanged(history: Sample[]): { text: string; t: number } | null {
  for (let i = history.length - 1; i > 0; i--) {
    const a = history[i - 1], b = history[i];
    if (Math.abs(a.max_leverage - b.max_leverage) < 0.05 && a.state === b.state && a.reduce_only === b.reduce_only) continue;
    const tighter = b.max_leverage < a.max_leverage;
    const hot = hottest(b);
    const lev = `Reflexes ${tighter ? "tightened" : "eased"} max leverage from ${a.max_leverage.toFixed(1)}x to ${b.max_leverage.toFixed(1)}x`;
    if (b.state !== a.state) {
      return { t: b.t, text: `${lev} because the Canary Score ${b.state > a.state ? "rose" : "fell"} to ${Math.round(b.ema * 100)} and the market moved from ${STATES[a.state]} to ${STATES[b.state]}.` };
    }
    if (tighter) return { t: b.t, text: `${lev} because Signals now price a ${Math.round(hot.p * 100)}% chance of a ${hot.label}.` };
    return { t: b.t, text: `${lev}. Risk has stayed lower, so limits loosen step by step, at most 1x per window.` };
  }
  return null;
}
