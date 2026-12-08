// Canary promo: a 13.5 s square motion piece on a white background.
// Every time below is in seconds; audio cues in ../mix.py use the same times.

import { loadFont } from "@remotion/fonts";
import React from "react";
import { AbsoluteFill, Easing, Img, spring, staticFile, useCurrentFrame } from "remotion";

loadFont({ family: "Geist", url: staticFile("fonts/geist-latin-wght-normal.woff2"), weight: "100 900" });
loadFont({ family: "Geist Mono", url: staticFile("fonts/geist-mono-latin-wght-normal.woff2"), weight: "100 900" });

export const FPS = 60;
export const SIZE = 1080;
export const DURATION = 13.5;

const INK = "#0b0b0c";
const INK2 = "#5f6066";
const BG = "#ffffff";
const AMBER = "#e9a908";
const DEEP = "#7a4a04";
const CREAM = "#f6ecd2";
const ROAST = "#140c03";
const FONT = "Geist, system-ui, sans-serif";
const MONO = "'Geist Mono', ui-monospace, monospace";

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smooth = Easing.bezier(0.33, 0, 0.2, 1);
const inOut = Easing.bezier(0.65, 0, 0.35, 1);
const ramp = (t: number, a: number, b: number, e: (x: number) => number = smooth) => e(clamp01((t - a) / (b - a)));
const lerp = (a: number, b: number, p: number) => a + (b - a) * p;
const sp = (t: number, start: number, stiffness = 170, damping = 14) =>
  spring({ frame: Math.round((t - start) * FPS), fps: FPS, config: { stiffness, damping, mass: 0.7 } });

/** Blur-to-sharp pop in, and an optional blur out. */
function pop(t: number, start: number, out?: number, outDur = 0.22): React.CSSProperties {
  const p = sp(t, start);
  let o = clamp01((t - start) / 0.12);
  let b = (1 - Math.min(p, 1)) * 14;
  let s = 0.55 + 0.45 * p;
  if (out !== undefined && t > out) {
    const q = ramp(t, out, out + outDur);
    o *= 1 - q;
    b += q * 16;
    s *= 1 + 0.12 * q;
  }
  return { opacity: o, filter: `blur(${b.toFixed(2)}px)`, transform: `scale(${s.toFixed(4)})` };
}

const typed = (text: string, t: number, start: number, cps: number) =>
  text.slice(0, Math.max(0, Math.min(text.length, Math.floor((t - start) * cps))));

const Caret: React.FC<{ t: number; h: number; color?: string }> = ({ t, h, color = INK }) => (
  <span style={{ display: "inline-block", width: Math.max(2, h * 0.07), height: h, background: color, marginLeft: 3, borderRadius: 2, opacity: Math.floor(t * 2.4) % 2 === 0 ? 1 : 0.15, verticalAlign: "middle" }} />
);

const Mark: React.FC<{ size: number; style?: React.CSSProperties }> = ({ size, style }) => (
  <Img src={staticFile("assets/canary-mark-black.svg")} style={{ width: size, height: size, display: "block", ...style }} />
);

/* ---------- Scene A: the browser pill builds, 0 to 2.8 ---------- */

const Btn: React.FC<{ t: number; at: number; bg: number; size: number; children: React.ReactNode; out: number }> = ({ t, at, bg, size, children, out }) => (
  <div style={{ width: size, height: size, borderRadius: size, display: "grid", placeItems: "center", background: `rgba(255,255,255,${bg})`, boxShadow: `0 6px 22px rgba(0,0,0,${0.07 * bg}), 0 0 0 1px rgba(0,0,0,${0.05 * bg})`, ...pop(t, at, out) }}>
    {children}
  </div>
);

const Chevron = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke={INK} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M15 5l-7 7 7 7" /></svg>
);
const Refresh = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={INK} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 12a8 8 0 1 1-2.6-5.9" /><path d="M20 4v5h-5" /></svg>
);
const More = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill={INK}><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>
);

const BrowserPill: React.FC<{ t: number }> = ({ t }) => {
  if (t > 3.0) return null;
  const out = 2.68;
  const grow = ramp(t, 1.95, 2.3, inOut);
  const bg = ramp(t, 1.9, 2.25);
  const scale = lerp(1.55, 1.85, grow);
  const fieldW = lerp(210, 340, grow);
  const loadP = ramp(t, 0.55, 1.35, inOut);
  const loadO = 1 - ramp(t, 1.35, 1.6);
  // The cursor dot drops in, rests, then dives into the field.
  const dropP = sp(t, 1.18, 190, 12);
  const dotY = lerp(-150, -70, dropP) + ramp(t, 1.8, 1.98, Easing.in(Easing.cubic)) * 70;
  const dotO = clamp01((t - 1.18) / 0.1) * (1 - ramp(t, 1.94, 2.0));
  const dotS = 1 - 0.5 * ramp(t, 1.85, 2.0);
  const typing = t > 2.05;
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, transform: `scale(${scale})`, position: "relative" }}>
        <Btn t={t} at={0.15} bg={bg} size={52} out={out}><Chevron /></Btn>
        <div style={{ width: fieldW, height: 52, borderRadius: 52, display: "flex", alignItems: "center", gap: 12, padding: "0 18px", background: `rgba(255,255,255,${bg})`, boxShadow: `0 6px 22px rgba(0,0,0,${0.07 * bg}), 0 0 0 1px rgba(0,0,0,${0.05 * bg})`, position: "relative", ...pop(t, 0.3, out), transform: undefined }}>
          <div style={{ ...pop(t, 0.3), opacity: (1 - grow) * clamp01((t - 0.3) / 0.12) }}>
            <Mark size={20} />
          </div>
          <div style={{ flex: 1, fontFamily: FONT, fontSize: 18, color: INK2, whiteSpace: "nowrap", position: "relative", marginLeft: lerp(0, -32, grow) }}>
            {!typing ? (
              <span style={{ ...pop(t, 0.45), display: "inline-block", opacity: (1 - ramp(t, 1.9, 2.02)) * clamp01((t - 0.45) / 0.12) }}>canary...</span>
            ) : (
              <span style={{ color: INK, fontSize: 19, fontWeight: 500 }}>
                {typed("Every market", t, 2.3, 32)}
                <Caret t={t} h={22} />
              </span>
            )}
            <div style={{ position: "absolute", left: 0, top: 30, height: 2.5, borderRadius: 2, width: `${loadP * 100}%`, opacity: loadO * clamp01((t - 0.55) / 0.1), background: `linear-gradient(90deg, ${DEEP}, ${AMBER} 55%, ${CREAM})` }} />
          </div>
          <div style={pop(t, 0.6)}>
            <Refresh />
          </div>
        </div>
        <Btn t={t} at={0.75} bg={bg} size={52} out={out}><More /></Btn>
        <div style={{ position: "absolute", left: "50%", top: "50%", width: 14, height: 14, marginLeft: -7, marginTop: -7 + dotY, borderRadius: 14, background: INK, opacity: dotO, transform: `scale(${dotS})`, filter: `blur(${(1 - Math.min(1, dropP)) * 6}px)` }} />
      </div>
    </AbsoluteFill>
  );
};

/* ---------- Scene B and C: chrome band, bloom, Ask Instinct chip, 2.7 to 5.0 ---------- */

/** Inset of the chrome layer: band, full bloom, chip, tile. */
function chromeClip(t: number) {
  const band = { w: 1080, h: 66, r: 0 };
  const full = { w: 1080, h: 1080, r: 0 };
  const chip = { w: 360, h: 100, r: 26 };
  const tile = { w: 128, h: 60, r: 16 };
  let w: number, h: number, r: number;
  if (t < 2.86) {
    const p = ramp(t, 2.68, 2.86, inOut);
    w = lerp(600, band.w, p);
    h = lerp(78, band.h, p);
    r = lerp(39, 0, p);
  } else if (t < 3.12) {
    ({ w, h, r } = band);
  } else if (t < 3.75) {
    const p = ramp(t, 3.12, 3.4, Easing.bezier(0.2, 0.9, 0.3, 1));
    w = full.w;
    h = lerp(band.h, full.h, p);
    r = 0;
  } else if (t < 4.45) {
    const p = ramp(t, 3.75, 4.1, inOut);
    w = lerp(full.w, chip.w, p);
    h = lerp(full.h, chip.h, p);
    r = lerp(0, chip.r, p);
  } else {
    const p = ramp(t, 4.45, 4.68, inOut);
    w = lerp(chip.w, tile.w, p);
    h = lerp(chip.h, tile.h, p);
    r = lerp(chip.r, tile.r, p);
  }
  return { w, h, r };
}

const Blob: React.FC<{ x: number; y: number; w: number; h: number; c: string; blur?: number }> = ({ x, y, w, h, c, blur = 70 }) => (
  <div style={{ position: "absolute", left: x - w / 2, top: y - h / 2, width: w, height: h, borderRadius: "50%", background: `radial-gradient(closest-side, ${c}, transparent)`, filter: `blur(${blur}px)` }} />
);

const ChromeField: React.FC<{ t: number }> = ({ t }) => {
  if (t < 2.66 || t > 5.0) return null;
  const { w, h, r } = chromeClip(t);
  const top = (SIZE - h) / 2;
  const left = (SIZE - w) / 2;
  const dark = ramp(t, 3.3, 3.7);
  const sheen = 1 - ramp(t, 3.15, 3.4) + ramp(t, 3.85, 4.15);
  const shift = (t - 2.7) * 90;
  const endO = 1 - ramp(t, 4.78, 4.95);
  const endB = ramp(t, 4.76, 4.95) * 18;
  const s = 1 - 0.35 * ramp(t, 4.76, 4.95);
  const o = Math.sin(t * 2.2);
  const k = Math.cos(t * 1.7);
  return (
    <AbsoluteFill style={{ clipPath: `inset(${top}px ${left}px ${top}px ${left}px round ${r}px)`, opacity: endO * clamp01((t - 2.66) / 0.06), filter: `blur(${endB}px)`, transform: `scale(${s})` }}>
      <AbsoluteFill style={{ background: `linear-gradient(160deg, ${CREAM}, #e8c36a 45%, ${lerp(0, 1, dark) > 0.5 ? "#3a2306" : "#d79e1a"} 100%)` }} />
      <Blob x={260 + 160 * o} y={300 + 90 * k} w={900} h={700} c={dark > 0 ? `rgba(20,12,3,${0.35 + 0.6 * dark})` : "rgba(20,12,3,0.35)"} />
      <Blob x={820 - 140 * k} y={260 + 120 * o} w={760} h={620} c="rgba(255,250,235,0.95)" />
      <Blob x={600 + 200 * o} y={760 - 80 * k} w={1000} h={600} c={`rgba(233,169,8,${0.9 - 0.3 * dark})`} />
      <Blob x={180 - 60 * k} y={820 + 60 * o} w={700} h={600} c="rgba(122,74,4,0.85)" />
      <Blob x={540 + 120 * k} y={540 + 60 * o} w={520} h={300} c={`rgba(255,255,255,${0.75 - 0.55 * dark})`} blur={50} />
      <Blob x={900 + 50 * o} y={900} w={600} h={500} c={`rgba(5,3,2,${0.25 + 0.6 * dark})`} />
      {/* Chrome sheen: a brushed metal gradient that reads on the band and the chip. */}
      <AbsoluteFill style={{ opacity: clamp01(sheen) * 0.9, mixBlendMode: "soft-light", background: `linear-gradient(100deg, #000 0%, #fff ${(10 + shift) % 120}%, #000 ${(28 + shift) % 120}%, #fff ${(52 + shift) % 120}%, #000 80%, #fff 100%)` }} />
      <AbsoluteFill style={{ opacity: ramp(t, 3.85, 4.15) * 0.85, background: `linear-gradient(100deg, ${ROAST} 0%, ${DEEP} 18%, #f3d27a ${38 + 10 * Math.sin(t * 3)}%, ${AMBER} 55%, #4a2c04 78%, #c8932a 100%)` }} />
    </AbsoluteFill>
  );
};

const BandText: React.FC<{ t: number }> = ({ t }) => {
  if (t < 2.7 || t > 3.75) return null;
  const spread = ramp(t, 3.35, 3.7);
  const full = "Every market has a canary";
  const shown = t < 2.84 ? "Every market" : "Every market" + typed(" has a canary", t, 2.84, 52);
  const o = clamp01((t - 2.7) / 0.1) * (1 - ramp(t, 3.5, 3.72));
  const words = (spread > 0 ? full : shown).split(" ");
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", opacity: o, filter: `blur(${spread * 6}px)` }}>
      <div style={{ fontFamily: FONT, fontSize: 34, fontWeight: 500, color: "#fff", textShadow: "0 1px 12px rgba(40,24,4,0.45)", display: "flex", gap: lerp(10, 44, spread), alignItems: "center", transform: `translateX(${spread * -20}px)` }}>
        {words.map((w, i) => <span key={i}>{w}</span>)}
        {spread === 0 && <Caret t={t} h={34} color="#fff" />}
      </div>
    </AbsoluteFill>
  );
};

const ChipText: React.FC<{ t: number }> = ({ t }) => {
  if (t < 4.0 || t > 4.6) return null;
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
      <div style={{ fontFamily: FONT, fontSize: 38, fontWeight: 500, color: "#fff", textShadow: "0 1px 10px rgba(20,12,3,0.5)", ...pop(t, 4.05, 4.4, 0.18) }}>Ask Instinct</div>
    </AbsoluteFill>
  );
};

/* ---------- Scene D: kinetic words, 5.0 to 6.3 ---------- */

const scrollX = (t: number) => lerp(700, -2080, ramp(t, 5.42, 6.3, Easing.bezier(0.3, 0, 0.7, 1)));

const Kinetic: React.FC<{ t: number }> = ({ t }) => {
  if (t < 4.95 || t > 6.4) return null;
  const v = Math.abs(scrollX(t + 1 / FPS) - scrollX(t));
  const blurX = Math.min(14, v * 0.2);
  return (
    <AbsoluteFill>
      <svg width="0" height="0" style={{ position: "absolute" }}>
        <filter id="hblur" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation={`${blurX.toFixed(2)} 0`} />
        </filter>
      </svg>
      <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
        <div style={{ fontFamily: FONT, fontSize: 84, fontWeight: 500, letterSpacing: -2, color: INK, ...pop(t, 5.0, 5.36, 0.12) }}>will</div>
      </AbsoluteFill>
      {t > 5.4 && (
        <AbsoluteFill style={{ justifyContent: "center" }}>
          <div style={{ position: "absolute", left: 0, top: 430, whiteSpace: "nowrap", fontFamily: FONT, fontSize: 210, fontWeight: 600, letterSpacing: -8, color: INK, transform: `translateX(${scrollX(t)}px)`, filter: "url(#hblur)" }}>
            this feed drift 5%?
          </div>
        </AbsoluteFill>
      )}
    </AbsoluteFill>
  );
};

/* ---------- Scenes E to G: sentence, rolling ticker, Reading Signals, cards ---------- */

const TICKERS = [
  { sym: "ETH", c1: "#c9cdd6", c2: "#5b6170" },
  { sym: "BTC", c1: "#f6d08a", c2: "#b4730a" },
  { sym: "SOL", c1: "#f7dd8f", c2: AMBER },
];

function rollIndex(t: number) {
  // Rolls on 6.86 and 7.2, landing on SOL.
  return sp(t, 6.86, 260, 18) + sp(t, 7.2, 260, 18);
}

const TickerChip: React.FC<{ t: number }> = ({ t }) => {
  const idx = rollIndex(t);
  const step = 58;
  const ghosts = 1 - ramp(t, 8.3, 8.6);
  return (
    <div style={{ position: "relative", height: 64, width: 172, ...pop(t, 6.5) }}>
      <div style={{ position: "absolute", inset: 0, borderRadius: 16, background: "#f1f1ef", boxShadow: "inset 0 0 0 1px rgba(0,0,0,0.06)" }} />
      {TICKERS.map((k, i) => {
        const d = i - idx;
        const a = Math.abs(d);
        const vis = a < 0.5 ? 1 : 0.32 * ghosts * clamp01(1.6 - a);
        return (
          <div key={k.sym} style={{ position: "absolute", left: 10, top: 10 + d * step, height: 44, display: "flex", alignItems: "center", gap: 12, opacity: vis, filter: `blur(${Math.min(6, a * 4)}px)`, transform: `scale(${1 - Math.min(0.25, a * 0.2)})`, transformOrigin: "left center" }}>
            <div style={{ width: 44, height: 44, borderRadius: 12, background: `linear-gradient(140deg, ${k.c1}, ${k.c2})`, display: "grid", placeItems: "center", fontFamily: MONO, fontWeight: 700, fontSize: 20, color: "#fff", boxShadow: "inset 0 1px 0 rgba(255,255,255,0.6)" }}>{k.sym[0]}</div>
            <span style={{ fontFamily: FONT, fontSize: 40, fontWeight: 500, color: INK }}>{k.sym}</span>
          </div>
        );
      })}
    </div>
  );
};

const Collapse: React.FC<{ t: number; at: number; out: number; max: number; children: React.ReactNode }> = ({ t, at, out, max, children }) => {
  const q = ramp(t, out, out + 0.3, inOut);
  return (
    <div style={{ maxWidth: lerp(max, 0, q), overflow: "visible", whiteSpace: "nowrap", ...pop(t, at, out, 0.2) }}>
      <div style={{ paddingRight: lerp(16, 0, q) }}>{children}</div>
    </div>
  );
};

const Spinner: React.FC<{ t: number }> = ({ t }) => (
  <svg width="30" height="30" viewBox="0 0 30 30" style={{ transform: `rotate(${t * 420}deg)` }}>
    <circle cx="15" cy="15" r="11" fill="none" stroke="rgba(122,74,4,0.18)" strokeWidth="3" />
    <path d="M15 4a11 11 0 0 1 11 11" fill="none" stroke={DEEP} strokeWidth="3" strokeLinecap="round" />
  </svg>
);

const Reading: React.FC<{ t: number }> = ({ t }) => {
  const grow = ramp(t, 7.55, 7.85, inOut) * (1 - ramp(t, 8.28, 8.5, inOut));
  const dots = ".".repeat(1 + (Math.floor(t * 5) % 3));
  const shimmer = ((t - 7.5) * 160) % 400;
  return (
    <div style={{ maxWidth: lerp(0, 420, grow), overflow: "hidden", opacity: clamp01(grow * 1.4), filter: `blur(${(1 - grow) * 10}px)` }}>
      <div style={{ marginLeft: 14, height: 64, borderRadius: 16, padding: "0 26px 0 18px", display: "flex", alignItems: "center", gap: 14, whiteSpace: "nowrap", background: `linear-gradient(100deg, rgba(246,236,210,0.9), rgba(233,169,8,0.28) 60%, rgba(246,236,210,0.9))`, boxShadow: "inset 0 0 0 1px rgba(122,74,4,0.12)" }}>
        <Spinner t={t} />
        <span style={{ fontFamily: FONT, fontSize: 38, fontWeight: 500, backgroundImage: `linear-gradient(90deg, ${INK} ${shimmer - 120}px, #b07a10 ${shimmer - 40}px, ${INK} ${shimmer + 40}px)`, WebkitBackgroundClip: "text", backgroundClip: "text", color: "transparent" }}>
          Reading Signals<span style={{ display: "inline-block", width: 36 }}>{dots}</span>
        </span>
      </div>
    </div>
  );
};

const Sentence: React.FC<{ t: number }> = ({ t }) => {
  if (t < 6.2 || t > 10.9) return null;
  const out = 7.42;
  // After Reading Signals the chip slides left to make room for the cards.
  const left = ramp(t, 8.35, 8.75, inOut);
  const chipScale = lerp(1, 0.72, left);
  const word = (w: string, at: number, max = 260) => (
    <Collapse t={t} at={at} out={out} max={max}>
      <span style={{ fontFamily: FONT, fontSize: 54, fontWeight: 500, letterSpacing: -1, color: INK }}>{w}</span>
    </Collapse>
  );
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
      <div style={{ display: "flex", alignItems: "center" }}>
        {word("will", 6.25)}
        {word("the", 6.33)}
        <div style={{ transform: `scale(${chipScale})`, marginRight: 16 * (1 - ramp(t, out, out + 0.3)) }}>
          <TickerChip t={t} />
        </div>
        {word("feed", 6.62)}
        {word("drift", 6.7)}
        {word("5%?", 6.78, 200)}
        <Reading t={t} />
        <div style={{ width: lerp(0, 780, left) }} />
      </div>
    </AbsoluteFill>
  );
};

const CARDS = [
  { src: "assets/signals.png", label: "Signals", at: 8.5, w: 720, crop: { w: 1860, h: 696 } },
  { src: "assets/score.png", label: "Canary Score", at: 9.0, w: 640, crop: { w: 1240, h: 500 } },
  { src: "assets/reflexes.png", label: "Reflexes", at: 9.5, w: 680, crop: { w: 1100, h: 270 } },
  { src: "assets/chart.png", label: "Trading feed vs reference", at: 10.0, w: 600, crop: { w: 1328, h: 998 } },
];

const Cards: React.FC<{ t: number }> = ({ t }) => {
  if (t < 8.4) return null;
  const cx = 690;
  return (
    <AbsoluteFill>
      {CARDS.map((c, i) => {
        if (t < c.at) return null;
        const p = sp(t, c.at, 150, 16);
        const tint = 0.8 * (1 - ramp(t, c.at + 0.05, c.at + 0.45));
        // How many cards landed on top of this one.
        const depth = CARDS.slice(i + 1).reduce((d, n) => d + sp(t, n.at, 150, 18), 0);
        const h = (c.w * c.crop.h) / c.crop.w;
        const x = cx - c.w / 2 - depth * 56 + (1 - p) * 140;
        const y = 540 - h / 2 + (1 - p) * 70;
        const s = (0.82 + 0.18 * p) * (1 - 0.07 * depth);
        const rot = -3.2 * Math.min(depth, 2) + (1 - p) * 6;
        const o = clamp01((t - c.at) / 0.1) * (1 - ramp(depth, 1.6, 2.6));
        return (
          <div key={c.label} style={{ position: "absolute", left: x, top: y, width: c.w, transform: `scale(${s}) rotate(${rot}deg)`, transformOrigin: "left center", opacity: o, filter: `blur(${(1 - Math.min(1, p)) * 14 + depth * 1.2}px)` }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, marginLeft: 4, fontFamily: FONT, fontSize: 17, fontWeight: 500, color: INK2, opacity: 1 - clamp01(depth) * 0.6 }}>
              <Mark size={16} style={{ opacity: 0.8 }} />
              {c.label}
            </div>
            <div style={{ position: "relative", width: c.w, height: h, borderRadius: 20, overflow: "hidden", background: "#fafafa", boxShadow: "0 30px 60px -20px rgba(20,12,3,0.28), 0 0 0 1px rgba(0,0,0,0.07)" }}>
              <Img src={staticFile(c.src)} style={{ position: "absolute", left: 0, top: 0, width: (c.w * (c.src.includes("signals") ? 2784 : c.src.includes("reflexes") ? 1514 : c.crop.w)) / c.crop.w, height: "auto" }} />
              <div style={{ position: "absolute", inset: 0, background: `linear-gradient(135deg, rgba(233,169,8,0.85), rgba(122,74,4,0.6))`, mixBlendMode: "multiply", opacity: tint }} />
              <div style={{ position: "absolute", inset: 0, background: `rgba(255,255,255,${0.25 * clamp01(depth)})` }} />
            </div>
          </div>
        );
      })}
    </AbsoluteFill>
  );
};

/* ---------- Scene I: end card on white, 10.85 to 13.5 ---------- */

const EndCard: React.FC<{ t: number }> = ({ t }) => {
  if (t < 10.8) return null;
  const markIn = sp(t, 11.55, 160, 13);
  const shiftX = -46 * ramp(t, 11.45, 11.8, inOut);
  const glow = 0.75 + 0.25 * Math.sin((t - 11.6) * 3);
  const words = ["Trade", "with", "Instinct"];
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 18, transform: `translateX(${shiftX}px)` }}>
        {words.map((w, i) => (
          <span key={w} style={{ fontFamily: FONT, fontSize: 76, fontWeight: 500, letterSpacing: -2.5, color: INK, display: "inline-block", ...pop(t, 10.9 + i * 0.11) }}>{w}</span>
        ))}
        <div style={{ position: "relative", width: lerp(0, 84, ramp(t, 11.45, 11.8, inOut)), height: 84 }}>
          <div style={{ position: "absolute", left: 12, top: -30, width: 150, height: 150, borderRadius: 150, background: `radial-gradient(closest-side, rgba(233,169,8,${0.55 * glow}), rgba(233,169,8,0) 70%)`, opacity: clamp01(markIn), filter: "blur(6px)" }} />
          <div style={{ position: "absolute", left: 18, top: 2, opacity: clamp01((t - 11.55) / 0.1), transform: `scale(${0.4 + 0.6 * markIn}) rotate(${(1 - markIn) * -25}deg)`, filter: `blur(${(1 - Math.min(1, markIn)) * 10}px)` }}>
            <Mark size={80} />
          </div>
        </div>
      </div>
      <div style={{ position: "absolute", top: 610, fontFamily: MONO, fontSize: 23, letterSpacing: 0.5, color: INK2, ...pop(t, 12.15) }}>
        Canary Markets <span style={{ color: AMBER, margin: "0 10px" }}>●</span> Live on Solana devnet
      </div>
    </AbsoluteFill>
  );
};

export const Promo: React.FC = () => {
  const t = useCurrentFrame() / FPS;
  // Everything before the end card blurs out together at 10.45.
  const outP = ramp(t, 10.42, 10.82);
  return (
    <AbsoluteFill style={{ background: BG, overflow: "hidden" }}>
      <AbsoluteFill style={{ opacity: 1 - outP, filter: outP > 0 ? `blur(${outP * 26}px)` : undefined, transform: `scale(${1 + 0.06 * outP})` }}>
        <BrowserPill t={t} />
        <ChromeField t={t} />
        <BandText t={t} />
        <ChipText t={t} />
        <Kinetic t={t} />
        <Sentence t={t} />
        <Cards t={t} />
      </AbsoluteFill>
      <EndCard t={t} />
    </AbsoluteFill>
  );
};
