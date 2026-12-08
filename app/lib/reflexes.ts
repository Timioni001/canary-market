// User-facing wording for risk events. The simulator and the chain speak in
// internal names (canary, risk state); screens speak Instinct, Signals and
// Reflexes. Only the words change, never the numbers.
import type { SimEvent } from "./replay";

/** True for the events that are automatic limit changes (Reflexes). */
export const isReflex = (e: Pick<SimEvent, "kind">) => e.kind === "limit" || e.kind === "state";

export function voice(e: Pick<SimEvent, "kind" | "text">): string {
  const t = e.text;
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^Max leverage ([\d.]+)x -> ([\d.]+)x$/))) {
    const from = Number(m[1]), to = Number(m[2]);
    return `Reflexes ${to < from ? "tightened" : "eased"} max leverage to ${m[2]}x (was ${m[1]}x).`;
  }
  if (t === "Reduce-only on") return "Reflexes switched the market to reduce-only.";
  if (t === "Reduce-only off") return "Reflexes lifted reduce-only.";
  if ((m = t.match(/^Risk state (\w+) -> (\w+) \(smoothed score (\d+)\)$/))) return `Reflexes moved the market from ${m[1]} to ${m[2]}. Canary Score ${m[3]}.`;
  if ((m = t.match(/^(\S+) \/ (\S+) canary settled (YES|NO) \(max deviation ([^)]+)\)(.*)$/))) {
    const paid = m[5].replace(/, paid (\$[\d.,]+) to protection holders/, " and paid $1 to Canary Shield holders");
    return `The ${m[1]} / ${m[2]} signal settled ${m[3]} (largest drift ${m[4]})${paid}.`;
  }
  if ((m = t.match(/^Vault auto-bought (\$[\d.,]+) of canary protection at state (\w+)$/))) return `The vault bought ${m[1]} of Canary Shield by reflex at ${m[2]}.`;
  return t
    .replace(/one-tap protection/g, "Canary Shield")
    .replace(/^Optimizer: /, "Canary Shield: ");
}
