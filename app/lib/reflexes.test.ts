import { test } from "node:test";
import assert from "node:assert/strict";
import { voice, isReflex } from "./reflexes.ts";

test("limit and state events read as Reflexes", () => {
  assert.equal(voice({ kind: "limit", text: "Max leverage 20.0x -> 5.0x" }), "Reflexes tightened max leverage to 5.0x (was 20.0x).");
  assert.equal(voice({ kind: "limit", text: "Max leverage 5.0x -> 9.5x" }), "Reflexes eased max leverage to 9.5x (was 5.0x).");
  assert.equal(voice({ kind: "limit", text: "Reduce-only on" }), "Reflexes switched the market to reduce-only.");
  assert.equal(voice({ kind: "state", text: "Risk state Normal -> Elevated (smoothed score 28)" }), "Reflexes moved the market from Normal to Elevated. Canary Score 28.");
  assert.ok(isReflex({ kind: "limit" }) && isReflex({ kind: "state" }) && !isReflex({ kind: "trade" }));
});

test("settlements and protection read as Signals and Canary Shield", () => {
  assert.equal(voice({ kind: "settlement", text: "2% / 15m canary settled NO (max deviation 0.13%)" }), "The 2% / 15m signal settled NO (largest drift 0.13%).");
  assert.equal(voice({ kind: "settlement", text: "5% / 1h canary settled YES (max deviation 7.10%), paid $16000 to protection holders" }), "The 5% / 1h signal settled YES (largest drift 7.10%) and paid $16000 to Canary Shield holders.");
  assert.equal(voice({ kind: "protection", text: "Vault auto-bought $500 of canary protection at state Critical" }), "The vault bought $500 of Canary Shield by reflex at Critical.");
  assert.equal(voice({ kind: "trade", text: "Trader A opens a $200k long at 10.0x and buys one-tap protection for $3078" }), "Trader A opens a $200k long at 10.0x and buys Canary Shield for $3078");
});

test("no event text keeps internal market words", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  for (const f of readdirSync("public/replays").filter((x) => x !== "index.json")) {
    const d = JSON.parse(readFileSync(`public/replays/${f}`, "utf8"));
    for (const e of [...d.on.events, ...d.off.events]) assert.doesNotMatch(voice(e), /canar(y|ies)\b(?! Score| Shield)/i, `${f}: ${voice(e)}`);
  }
});
