// Scene recorder for the Canary videos. One Playwright context per scene,
// a 1920x1080 viewport at deviceScaleFactor 2. Frames come from
// page.screencast (JPEG, real timestamps; frames arrive at the CSS
// viewport size, so the viewport is the video size) and ffmpeg turns them
// into a 30 fps H.264 clip. A visible cursor follows eased mouse paths,
// and every click is logged with its time and bounding box so the editor
// can place zooms and ripples. Scrollbars are hidden. A Wallet Standard
// test wallet signs in Node with a fresh devnet key, so every transaction
// is real.

import { createRequire } from "node:module";
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const { chromium } = createRequire(import.meta.url)("playwright");

export const VIEW = { width: 1920, height: 1080 };
const FPS = 30;
const ALPH = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const b58 = (buf) => { let n = BigInt("0x" + Buffer.from(buf).toString("hex")); let s = ""; while (n > 0n) { s = ALPH[Number(n % 58n)] + s; n /= 58n; } for (const x of buf) { if (x === 0) s = "1" + s; else break; } return s; };

export function walletFromSeed(seed) {
  const priv = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
  const pub = createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(-32);
  return { priv, pub, address: b58(pub) };
}

const CURSOR_CSS = `
  html { scrollbar-width: none !important; }
  ::-webkit-scrollbar { display: none !important; }
  #__cur { position: fixed; left: 0; top: 0; width: 26px; height: 26px; z-index: 2147483647; pointer-events: none; transform: translate(-100px, -100px); }
`;
const CURSOR_SVG = `<svg viewBox="0 0 24 24" width="26" height="26"><path d="M4 2.5v17.2l4.6-4.4 3 6.6 3-1.3-3-6.5h6.4z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;

export async function openBrowser() { return chromium.launch(); }

/**
 * Start a scene. Returns helpers bound to a fresh recording page.
 * wallet: { pub, address, priv } or null.
 */
export async function scene(browser, { name, outDir, wallet, colorScheme = "dark", storage }) {
  mkdirSync(outDir, { recursive: true });
  const ctx = await browser.newContext({
    viewport: VIEW, deviceScaleFactor: 2, colorScheme,
    storageState: storage,
  });
  if (wallet) {
    await ctx.exposeFunction("__demoSign", (bytes) => [...sign(null, Buffer.from(bytes), wallet.priv)]);
    await ctx.addInitScript(installWallet, { pubkey: [...wallet.pub], address: wallet.address });
  }
  await ctx.addInitScript(({ css, svg }) => {
    const add = () => {
      if (document.getElementById("__cur")) return;
      const st = document.createElement("style"); st.textContent = css; document.head.appendChild(st);
      const c = document.createElement("div"); c.id = "__cur"; c.innerHTML = svg; document.body.appendChild(c);
      const p = window.__curPos; if (p) c.style.transform = `translate(${p[0] - 4}px, ${p[1] - 2}px)`;
    };
    window.addEventListener("mousemove", (e) => { window.__curPos = [e.clientX, e.clientY]; const c = document.getElementById("__cur"); if (c) c.style.transform = `translate(${e.clientX - 4}px, ${e.clientY - 2}px)`; }, true);
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", add); else add();
    new MutationObserver(add).observe(document.documentElement, { childList: true, subtree: false });
  }, { css: CURSOR_CSS, svg: CURSOR_SVG });

  const page = await ctx.newPage();
  const raw = `${outDir}/raw/${name}`;
  rmSync(raw, { recursive: true, force: true }); mkdirSync(raw, { recursive: true });
  const frames = [];
  await page.screencast.start({ size: VIEW, quality: 92, onFrame: ({ data, timestamp }) => {
    const f = `${raw}/${String(frames.length).padStart(6, "0")}.jpg`; writeFileSync(f, data); frames.push([f, timestamp]);
  } });
  const t0 = Date.now();
  const events = [];
  // Event times are wall clock; done() rebases them on the first frame.
  const now = () => (Date.now() - t0) / 1000;
  let pos = [VIEW.width * 0.62, VIEW.height * 0.55];
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const wait = (ms) => page.waitForTimeout(ms);
  const rand = (a, b) => a + Math.random() * (b - a);

  async function moveTo(x, y, ms = rand(450, 650)) {
    const [sx, sy] = pos; const steps = Math.max(12, Math.round(ms / 16));
    for (let i = 1; i <= steps; i++) {
      const k = ease(i / steps);
      // A slight arc reads as a hand, not a robot.
      const arc = Math.sin(Math.PI * (i / steps)) * Math.min(40, Math.hypot(x - sx, y - sy) * 0.08);
      await page.mouse.move(sx + (x - sx) * k, sy + (y - sy) * k - arc);
      await wait(ms / steps);
    }
    pos = [x, y];
  }
  async function boxOf(target) {
    const loc = typeof target === "string" ? page.locator(target).first() : target;
    await loc.waitFor({ state: "visible", timeout: 30000 });
    await loc.scrollIntoViewIfNeeded();
    return { loc, box: await loc.boundingBox() };
  }
  async function hover(target, ms) {
    const { box } = await boxOf(target);
    await moveTo(box.x + box.width / 2, box.y + box.height / 2, ms);
    events.push({ t: now(), type: "hover", box: scale(box) });
    return box;
  }
  async function click(target, { label = "", ms } = {}) {
    const { box } = await boxOf(target);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await moveTo(x, y, ms);
    await wait(rand(120, 220));
    events.push({ t: now(), type: "click", label, x, y, box: scale(box) });
    await page.mouse.down(); await wait(70); await page.mouse.up();
    return box;
  }
  async function type(text, cps = rand(8, 12)) { for (const ch of text) { await page.keyboard.type(ch); await wait(1000 / cps); } }
  /** Eased smooth scroll to put an element's top at `offset` px from the top. */
  async function scrollTo(target, { offset = 90, ms = 1400 } = {}) {
    const y = await page.locator(target).first().evaluate((el, off) => el.getBoundingClientRect().top + window.scrollY - off, offset);
    const from = await page.evaluate(() => window.scrollY);
    const steps = Math.round(ms / 16);
    for (let i = 1; i <= steps; i++) { await page.evaluate((v) => window.scrollTo(0, v), from + (y - from) * ease(i / steps)); await wait(ms / steps); }
    events.push({ t: now(), type: "scroll", to: target });
  }
  async function scrollBy(dy, ms = 1200) {
    const from = await page.evaluate(() => window.scrollY); const steps = Math.round(ms / 16);
    for (let i = 1; i <= steps; i++) { await page.evaluate((v) => window.scrollTo(0, v), from + dy * ease(i / steps)); await wait(ms / steps); }
  }
  function mark(label, extra = {}) { events.push({ t: now(), type: "mark", label, ...extra }); }
  async function pause() { await wait(rand(600, 900)); }
  async function goto(path, base) {
    await page.goto(base + path, { waitUntil: "load" });
    await page.mouse.move(pos[0], pos[1]);
  }
  async function done() {
    mark("end");
    const tEnd = Date.now();
    await page.screencast.stop();
    await ctx.close();
    // Frame timestamps are epoch ms; each frame lasts until the next one.
    const first = frames[0][1];
    const list = frames.map(([f, ts], i) => `file '${f}'\nduration ${(((frames[i + 1]?.[1] ?? tEnd) - ts) / 1000).toFixed(4)}`);
    writeFileSync(`${raw}/list.txt`, list.join("\n") + `\nfile '${frames.at(-1)[0]}'\n`);
    const out = `${outDir}/${name}.mp4`;
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", `${raw}/list.txt`, "-vf", `fps=${FPS},format=yuv420p`, "-c:v", "libx264", "-preset", "medium", "-crf", "14", "-movflags", "+faststart", out]);
    rmSync(raw, { recursive: true, force: true });
    const shift = (first - t0) / 1000;
    for (const e of events) e.t = +(e.t - shift).toFixed(3);
    writeFileSync(`${outDir}/${name}.json`, JSON.stringify({ name, viewport: VIEW, video: { ...VIEW, fps: FPS }, events }, null, 1));
    return out;
  }
  // CSS px equal video px.
  const scale = (b) => ({ x: b.x, y: b.y, w: b.width, h: b.height });
  return { page, ctx, moveTo, hover, click, type, scrollTo, scrollBy, mark, pause, wait, goto, done, now, events };
}

// Wallet Standard test wallet, injected before any page script runs.
function installWallet({ pubkey, address }) {
  const publicKey = new Uint8Array(pubkey);
  const account = { address, publicKey, chains: ["solana:devnet"], features: ["solana:signTransaction"] };
  const listeners = {};
  const cu16 = (b, o) => { let v = 0, s = 0, i = 0; for (;;) { const x = b[o + i++]; v |= (x & 0x7f) << s; if (!(x & 0x80)) break; s += 7; } return [v, i]; };
  async function signTx(tx) {
    const [n, l] = cu16(tx, 0);
    const msg = tx.slice(l + 64 * n);
    const p = msg[0] & 0x80 ? 1 : 0;
    const required = msg[p];
    const [nk, kl] = cu16(msg, p + 3);
    let at = -1;
    for (let k = 0; k < Math.min(nk, required); k++) { const key = msg.slice(p + 3 + kl + 32 * k, p + 3 + kl + 32 * (k + 1)); if (key.every((v, i) => v === publicKey[i])) at = k; }
    if (at < 0) throw new Error("wallet is not a signer");
    const sig = new Uint8Array(await window.__demoSign([...msg]));
    const out = tx.slice(); out.set(sig, l + 64 * at); return out;
  }
  const wallet = {
    version: "1.0.0", name: "Demo Wallet", icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxIDEiLz4=",
    chains: ["solana:devnet"], accounts: [],
    features: {
      "standard:connect": { version: "1.0.0", connect: async () => { wallet.accounts = [account]; (listeners.change ?? []).forEach((f) => f({ accounts: wallet.accounts })); return { accounts: wallet.accounts }; } },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => { wallet.accounts = []; } },
      "standard:events": { version: "1.0.0", on: (ev, f) => { (listeners[ev] ??= []).push(f); return () => { listeners[ev] = listeners[ev].filter((x) => x !== f); }; } },
      "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: async (...inputs) => Promise.all(inputs.map(async (i) => ({ signedTransaction: await signTx(i.transaction) }))) },
    },
  };
  const register = ({ register }) => register(wallet);
  try { window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register })); } catch {}
  try { window.addEventListener("wallet-standard:app-ready", ({ detail: api }) => register(api)); } catch {}
}
