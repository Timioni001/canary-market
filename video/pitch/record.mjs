// Records the pitch scenes against the real product on devnet.
// BASE: the production build served locally against the live devnet
// indexer (see brief.md). SEED: a fresh 32-byte key file for the demo
// wallet; it is created if missing and never printed.
//
//   node record.mjs [scene ...]

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { openBrowser, scene, walletFromSeed } from "../tools/recorder.mjs";

const BASE = process.env.BASE ?? "http://localhost:4175";
const OUT = new URL("./clips", import.meta.url).pathname;
const SEED = process.env.SEED ?? new URL("../work/pitch-wallet.json", import.meta.url).pathname;
if (!existsSync(SEED)) writeFileSync(SEED, JSON.stringify([...randomBytes(32)]), { mode: 0o600 });
const wallet = walletFromSeed(Buffer.from(JSON.parse(readFileSync(SEED, "utf8")).slice(0, 32)));
console.log("demo wallet", wallet.address);

// The one-time risk disclosure was accepted earlier in this browser profile.
const accepted = { cookies: [], origins: [{ origin: BASE, localStorage: [{ name: "canary.riskAccepted.v1", value: "1" }, { name: "canary.guide.dismissed.v1", value: "1" }] }] };

const SCENES = {
  async s1_intro(b) {
    const s = await scene(b, { name: "s1_intro", outDir: OUT, storage: accepted });
    await s.goto("/", BASE);
    await s.page.locator('[aria-label="Instinct for SOL-PERP, live"]').waitFor({ timeout: 30000 });
    s.mark("ready");
    await s.wait(1500);
    await s.hover("h1", 700);
    await s.wait(1600);
    await s.hover('[aria-label="Instinct for SOL-PERP, live"] .tag-plain', 650);
    s.mark("score");
    await s.wait(2200);
    await s.hover('[aria-label="Instinct for SOL-PERP, live"] p.inline-flex', 600);
    s.mark("signal");
    await s.wait(3500);
    return s.done();
  },

  async s2_hook(b) {
    const s = await scene(b, { name: "s2_hook", outDir: OUT, storage: accepted });
    await s.goto("/", BASE);
    await s.page.locator("#problem").waitFor();
    await s.wait(800);
    s.mark("ready");
    await s.scrollTo("#problem", { offset: 70, ms: 1600 });
    await s.pause();
    await s.hover("#problem-h", 600);
    await s.wait(2400);
    await s.click('#problem button:has-text("Without Instinct")', { label: "without" });
    s.mark("without");
    for (const k of [0, 1, 2, 3]) { await s.hover(`#problem ol li:nth-child(${k + 2}) p.font-display`, 520); await s.wait(1700); }
    s.mark("vault-loss");
    await s.wait(1200);
    await s.hover("#problem .font-display.text-2xl", 700);
    s.mark("stat");
    await s.wait(3200);
    return s.done();
  },

  async s3_trade(b) {
    const s = await scene(b, { name: "s3_trade", outDir: OUT, wallet, storage: accepted });
    await s.goto("/app/trade?m=SOL-PERP", BASE);
    await s.page.locator("button.pill-ink.h-14").first().waitFor({ timeout: 30000 });
    await s.wait(1200);
    s.mark("ready");
    // The chart beside the ticket: land on it, then run the crosshair along
    // the trading feed and the reference.
    const chart = s.page.locator('main section:has-text("Trading feed vs reference")').first();
    await chart.locator("canvas").first().waitFor({ timeout: 30000 });
    await s.wait(800);
    const cb = await chart.boundingBox();
    const y = cb.y + cb.height * 0.55;
    await s.moveTo(cb.x + cb.width * 0.12, y, 700);
    s.mark("chart-start", { box: { x: cb.x, y: cb.y, w: cb.width, h: cb.height } });
    await s.moveTo(cb.x + cb.width * 0.78, y - 20, 4200);
    s.mark("chart-end");
    await s.wait(500);
    await s.click('header button:has-text("Connect")', { label: "connect" });
    await s.wait(900);
    await s.click('text="Demo Wallet"', { label: "pick-wallet" });
    await s.wait(1500);
    s.mark("connected");
    await s.click('main button:has-text("Get test funds")', { label: "funds" });
    s.mark("funds-dialog");
    const t = await toast(s, /sent|added|could not|Too many/i, 90000);
    s.mark("funds-done", { text: t });
    await s.wait(900);
    await s.click('main button:has-text("$500")', { label: "size" });
    await s.pause();
    await s.click("main button.pill-ink.h-14", { label: "open-long" });
    const t2 = await toast(s, /sent on devnet|opened|not sent/i, 90000);
    s.mark("trade-done", { text: t2 });
    await s.hover("[data-sonner-toast]", 600);
    await s.wait(3000);
    return s.done();
  },

  async s4_instinct(b) {
    const s = await scene(b, { name: "s4_instinct", outDir: OUT, storage: accepted });
    await s.goto("/app/instinct", BASE);
    await s.page.locator("text=Recent Reflexes").waitFor({ timeout: 30000 });
    await s.wait(1000);
    s.mark("ready");
    await s.hover("main h1", 650);
    await s.wait(2200);
    await s.hover('main :text("Canary Score") >> nth=0', 600);
    s.mark("score");
    await s.wait(2600);
    await s.scrollTo('main :text("Signals") >> nth=0', { offset: 80, ms: 1300 });
    await s.pause();
    const cells = s.page.locator('main [role="group"] button, main .grid button').filter({ hasText: "depth" });
    await s.hover(cells.nth(0), 600); await s.wait(700);
    await s.hover(cells.nth(4), 600); await s.wait(400);
    await s.click(cells.nth(4), { label: "signal-5-1h" });
    s.mark("signal");
    await s.wait(1500);
    await s.scrollBy(520, 1500);
    await s.pause();
    s.mark("question");
    await s.hover('main :text("chance of a bad price") >> nth=0', 700);
    await s.wait(5200);
    return s.done();
  },

  async s5_reflexes(b) {
    const s = await scene(b, { name: "s5_reflexes", outDir: OUT, storage: accepted });
    await s.goto("/app/instinct", BASE);
    await s.page.locator("text=Recent Reflexes").waitFor({ timeout: 30000 });
    await s.wait(1000);
    s.mark("ready");
    await s.hover('main :text("Max leverage") >> nth=0', 600);
    s.mark("maxlev");
    await s.wait(2000);
    await s.hover('main li:has-text("Reflexes") >> nth=0', 650);
    s.mark("reflex");
    await s.wait(2400);
    await s.click('header a:has-text("Risk Feed")', { label: "risk-feed" });
    await s.page.locator("main ol li").first().waitFor({ timeout: 30000 });
    await s.wait(900);
    s.mark("feed");
    await s.scrollTo('main [role="tablist"]', { offset: 220, ms: 1500 });
    await s.pause();
    await s.hover('main li:has-text("Reflexes") >> nth=0', 700);
    await s.wait(2600);
    await s.hover('main a:has-text("See Instinct") >> nth=0', 600);
    await s.wait(2600);
    return s.done();
  },

  async s6_why(b) {
    const s = await scene(b, { name: "s6_why", outDir: OUT, storage: accepted });
    // Part 1: what a Signal settles on (Instinct, Signal detail).
    await s.goto("/app/instinct", BASE);
    await s.page.locator("text=Recent Reflexes").waitFor({ timeout: 30000 });
    await s.page.locator('main :text("Resolves YES")').first().evaluate((el) => { el.scrollIntoView({ block: "center" }); window.scrollBy(0, 120); });
    await s.wait(1200);
    s.mark("ready");
    await s.hover('main p:has-text("Resolves YES")', 650);
    s.mark("resolves");
    await s.wait(3600);
    await s.hover('main p:has-text("Reference:")', 600);
    s.mark("reference");
    await s.wait(7200);
    s.mark("part1-end");
    // Part 2: the same drift with Instinct on (landing replay).
    await s.goto("/", BASE);
    await s.page.locator("#problem").waitFor();
    await s.page.evaluate(() => { document.getElementById("problem").scrollIntoView({ block: "start" }); window.scrollBy(0, -70); });
    await s.wait(1200);
    s.mark("landing");
    await s.hover("#problem-h", 600);
    await s.wait(700);
    await s.click('#problem button:has-text("With Instinct")', { label: "with" });
    s.mark("with");
    for (const k of [0, 1, 2, 3]) { await s.hover(`#problem ol li:nth-child(${k + 2}) p.font-display`, 520); await s.wait(1900); }
    s.mark("shield");
    await s.wait(1200);
    s.mark("part2-end");
    // Part 3: Proof of Risk on the Risk Feed.
    await s.goto("/app/risk", BASE);
    await s.page.locator("text=verified by ZK proof").first().waitFor({ timeout: 40000 });
    await s.page.locator('main :text("Proof of Risk")').first().evaluate((el) => { el.scrollIntoView({ block: "start" }); window.scrollBy(0, -160); });
    await s.wait(1000);
    s.mark("proof");
    await s.hover('main :text("verified by ZK proof") >> nth=0', 700);
    await s.wait(6500);
    return s.done();
  },

  async s7_team(b) {
    const s = await scene(b, { name: "s7_team", outDir: OUT, storage: accepted });
    await s.goto("/protocol#proof", BASE);
    await s.wait(2500);
    s.mark("ready");
    await s.scrollTo("#proof", { offset: 70, ms: 1200 });
    await s.pause();
    const rows = s.page.locator("#proof a[href*='explorer.solana.com/address']");
    const n = Math.min(7, await rows.count());
    for (let i = 0; i < n; i += 2) { await s.hover(rows.nth(i), 480); await s.wait(900); }
    s.mark("programs");
    await s.wait(3000);
    return s.done();
  },

  async s8_vision(b) {
    const s = await scene(b, { name: "s8_vision", outDir: OUT, storage: accepted });
    await s.goto("/", BASE);
    await s.page.locator("#builders").waitFor();
    await s.wait(600);
    await s.page.evaluate(() => document.getElementById("builders").scrollIntoView({ block: "start" }));
    await s.page.evaluate(() => window.scrollBy(0, -40));
    await s.wait(1000);
    s.mark("ready");
    await s.hover("#builders-h", 650);
    await s.wait(2500);
    await s.hover("#builders pre", 700);
    s.mark("snippet");
    await s.wait(4200);
    await s.scrollTo('h2:has-text("Instinct on your side")', { offset: 160, ms: 1800 });
    s.mark("cta");
    await s.hover('a:has-text("Launch app") >> nth=-1', 700);
    await s.wait(5000);
    return s.done();
  },
};

async function toast(s, re, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const seen = await s.page.locator("[data-sonner-toast]").allInnerTexts();
    const hit = seen.find((t) => re.test(t));
    if (hit) return hit.replace(/\n/g, " ");
    await s.wait(300);
  }
  throw new Error("toast not seen");
}

const want = process.argv.slice(2);
const b = await openBrowser();
for (const [name, fn] of Object.entries(SCENES)) {
  if (want.length && !want.includes(name)) continue;
  try { console.log("recorded", await fn(b)); }
  catch (e) { console.log("FAILED", name, String(e.message ?? e).slice(0, 300)); }
}
await b.close();
