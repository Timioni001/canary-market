// Records the technical walkthrough in code-server (read-only, see
// code-server-settings.json). Keyboard only: Quick Open (Ctrl+P) to a file,
// then Go to Line (Ctrl+G). Frames come from page.screencast at 1920x1080 and
// ffmpeg encodes each section to a 30 fps clip. Every navigation is logged so
// edit.py can cut to the voiceover with straight cuts.
//
//   node record.mjs [section ...]      (code-server on CS, default :8090)

import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
const { chromium } = createRequire(import.meta.url)("playwright");

const CS = process.env.CS ?? "http://127.0.0.1:8090/?folder=/home/user/canary-market";
const OUT = new URL("./clips", import.meta.url).pathname;
const VIEW = { width: 1920, height: 1080 };
const rand = (a, b) => a + Math.random() * (b - a);

// Each target: [file, line, hold seconds after the jump].
export const SECTIONS = {
  t1_root: { sidebar: true, targets: [["Cargo.toml", 3, 22]] },
  t2_flow: {
    targets: [
      ["programs/oracle_aggregator/src/lib.rs", 3, 12],
      ["programs/oracle_aggregator/src/lib.rs", 167, 8],
      ["crates/canary-math/src/amm/pmamm.rs", 1, 9],
      ["programs/canary/src/lib.rs", 227, 9],
      ["programs/risk_controller/src/lib.rs", 117, 8],
      ["programs/risk_controller/src/lib.rs", 129, 8],
      ["programs/risk_controller/src/lib.rs", 165, 7],
      ["programs/perp_engine/src/lib.rs", 1119, 12],
    ],
  },
  t3_decisions: {
    targets: [
      ["crates/canary-math/src/controller.rs", 283, 14],
      ["programs/perp_engine/src/engine.rs", 140, 11],
      ["crates/canary-math/src/surface.rs", 324, 13],
    ],
  },
  t4_hardest: {
    targets: [
      ["crates/canary-math/src/amm/pmamm.rs", 40, 16],
      ["crates/canary-math/src/amm/pmamm.rs", 364, 10],
    ],
  },
  t5_proof: { terminal: `cargo test --workspace 2>&1 | grep "test result" | awk '{p+=$4; f+=$6; print} END {print p " passed, " f " failed"}'` },
  t6_next: { targets: [["docs/litepaper.md", 95, 14]] },
};

async function section(browser, name, spec) {
  const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 2 });
  await page.goto(CS);
  await page.waitForSelector(".monaco-workbench", { timeout: 60000 });
  await page.waitForTimeout(5000);
  // Explorer only for the repo tour; code sections get the full width.
  const sidebarOpen = await page.locator(".part.sidebar").isVisible();
  if (!!spec.sidebar !== sidebarOpen) { await page.keyboard.press("Control+b"); await page.waitForTimeout(600); }
  if (spec.sidebar) {
    // Expand programs and crates in the Explorer so the tree shows the layout.
    for (const dir of ["programs", "crates"]) {
      const row = page.locator(`.explorer-folders-view .monaco-list-row[aria-label="${dir}"]`).first();
      if (await row.count()) { await row.click(); await page.waitForTimeout(300); }
    }
  }

  const raw = `${OUT}/raw/${name}`;
  rmSync(raw, { recursive: true, force: true }); mkdirSync(raw, { recursive: true });
  const frames = [];
  await page.screencast.start({ size: VIEW, quality: 92, onFrame: ({ data, timestamp }) => {
    const f = `${raw}/${String(frames.length).padStart(6, "0")}.jpg`; writeFileSync(f, data); frames.push([f, timestamp]);
  } });
  const t0 = Date.now();
  const marks = [];
  const mark = (label, extra = {}) => marks.push({ t: (Date.now() - t0) / 1000, label, ...extra });
  const type = async (text, cps = rand(9, 11)) => { for (const ch of text) { await page.keyboard.type(ch); await page.waitForTimeout(1000 / cps); } };
  await page.waitForTimeout(1200);

  let open = null;
  for (const [file, line, hold] of spec.targets ?? []) {
    mark("nav_start", { file, line });
    if (file !== open) {
      await page.keyboard.press("Control+p"); await page.waitForTimeout(rand(350, 500));
      await type(file);
      await page.waitForTimeout(rand(600, 800));
      await page.keyboard.press("Enter"); await page.waitForTimeout(900);
      open = file;
    }
    await page.keyboard.press("Control+g"); await page.waitForTimeout(rand(300, 450));
    await type(String(line));
    await page.waitForTimeout(rand(250, 400));
    await page.keyboard.press("Enter");
    await page.waitForTimeout(250);
    mark("nav_end", { file, line });
    await page.waitForTimeout(hold * 1000);
  }

  if (spec.terminal) {
    await page.keyboard.press("Control+Backquote"); await page.waitForTimeout(2500);
    // Give the terminal the whole window so the output is readable.
    await page.locator('.part.panel [aria-label^="Maximize Panel"]').first().click();
    await page.waitForTimeout(1200);
    mark("terminal_open");
    await type(spec.terminal, rand(11, 13));
    mark("typed");
    await page.waitForTimeout(rand(600, 900));
    await page.keyboard.press("Enter");
    mark("run");
    await page.locator(".terminal-wrapper").getByText(/passed, \d+ failed/).waitFor({ timeout: 300000 });
    mark("result");
    await page.waitForTimeout(9000);
  }

  mark("end");
  const tEnd = Date.now();
  await page.screencast.stop();
  await page.close();
  const list = frames.map(([f, ts], i) => `file '${f}'\nduration ${(((frames[i + 1]?.[1] ?? tEnd) - ts) / 1000).toFixed(4)}`);
  writeFileSync(`${raw}/list.txt`, list.join("\n") + `\nfile '${frames.at(-1)[0]}'\n`);
  const out = `${OUT}/${name}.mp4`;
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", `${raw}/list.txt`, "-vf", "fps=30,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "12", "-movflags", "+faststart", out]);
  rmSync(raw, { recursive: true, force: true });
  const shift = (frames[0][1] - t0) / 1000;
  for (const m of marks) m.t = +(m.t - shift).toFixed(3);
  writeFileSync(`${OUT}/${name}.json`, JSON.stringify({ name, marks }, null, 1));
  return out;
}

const want = process.argv.slice(2);
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
for (const [name, spec] of Object.entries(SECTIONS)) {
  if (want.length && !want.includes(name)) continue;
  try { console.log("recorded", await section(browser, name, spec)); }
  catch (e) { console.log("FAILED", name, String(e.message ?? e).slice(0, 300)); }
}
await browser.close();
