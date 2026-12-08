import { Audio, Video } from "@remotion/media";
import { loadFont } from "@remotion/fonts";
import React from "react";
import {
  AbsoluteFill,
  Easing,
  Sequence,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import "./brand.css";
import edl from "../public/edl.json";

loadFont({ family: "Outfit", url: staticFile("fonts/outfit-latin-wght-normal.woff2"), weight: "100 900" });
loadFont({ family: "Geist", url: staticFile("fonts/geist-latin-wght-normal.woff2"), weight: "100 900" });
loadFont({ family: "Geist Mono", url: staticFile("fonts/geist-mono-latin-wght-normal.woff2"), weight: "100 900" });

type Zoom = { t: number; s: number; cx: number; cy: number };
type Seg = { src: string; from: number; trim: number; frames: number };
type Callout = { t: number; dur: number; text: string };
type Card = { kind: string; t: number; dur: number };
type Click = { t: number; x: number; y: number };
type SceneData = {
  id: string;
  start: number;
  frames: number;
  vo?: { src: string; at: number };
  segments?: Seg[];
  zooms?: Zoom[];
  callouts?: Callout[];
  cards?: Card[];
  clicks?: Click[];
  tail?: string;
};
type Caption = { start: number; end: number; lines: string[] };

const W = 1920;
const H = 1080;
const AMBER = "#e9a908";
const ZOOM_S = 0.35; // 350 ms zoom moves
const ease = Easing.bezier(0.45, 0, 0.2, 1);
const clampOpts = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

/** Keep the zoomed crop inside the frame. */
const clampCenter = (s: number, cx: number, cy: number) => ({
  cx: Math.min(Math.max(cx, W / 2 / s), W - W / 2 / s),
  cy: Math.min(Math.max(cy, H / 2 / s), H - H / 2 / s),
});

function zoomAt(zooms: Zoom[], t: number) {
  if (!zooms.length) return { s: 1, cx: W / 2, cy: H / 2 };
  let k = 0;
  for (let i = 0; i < zooms.length; i++) if (zooms[i].t <= t) k = i;
  const cur = { ...zooms[k], ...clampCenter(zooms[k].s, zooms[k].cx, zooms[k].cy) };
  if (k === 0) return cur;
  const p0 = zooms[k - 1];
  const prev = { ...p0, ...clampCenter(p0.s, p0.cx, p0.cy) };
  const p = ease(Math.min(1, Math.max(0, (t - zooms[k].t) / ZOOM_S)));
  return { s: prev.s + (cur.s - prev.s) * p, cx: prev.cx + (cur.cx - prev.cx) * p, cy: prev.cy + (cur.cy - prev.cy) * p };
}

const Footage: React.FC<{ scene: SceneData }> = ({ scene }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const z = zoomAt(scene.zooms ?? [], t);
  return (
    <AbsoluteFill style={{ backgroundColor: "#000", overflow: "hidden" }}>
      <AbsoluteFill style={{ transformOrigin: "0 0", transform: `translate(${W / 2 - z.cx * z.s}px, ${H / 2 - z.cy * z.s}px) scale(${z.s})` }}>
        {(scene.segments ?? []).map((s, i) => (
          <Sequence key={i} from={s.from} durationInFrames={s.frames} name={`${scene.id} shot ${i + 1}`}>
            <Video src={staticFile(s.src)} trimBefore={s.trim} muted style={{ width: W, height: H }} />
          </Sequence>
        ))}
        {(scene.clicks ?? []).map((k, i) => {
          // Cursor highlight: an amber halo on the pointer as it lands and clicks.
          // Clicks are logged at the exact pointer position, so the halo sits on it.
          const o = Math.min(interpolate(t, [k.t - 0.4, k.t - 0.25], [0, 1], clampOpts), interpolate(t, [k.t + 0.35, k.t + 0.6], [1, 0], clampOpts));
          if (o <= 0) return null;
          return <div key={`h${i}`} style={{ position: "absolute", left: k.x - 30, top: k.y - 30, width: 60, height: 60, borderRadius: 999, opacity: o, background: "radial-gradient(circle, rgb(233 169 8 / 0.34) 0%, rgb(233 169 8 / 0.16) 55%, transparent 72%)", boxShadow: "0 0 0 2px rgb(233 169 8 / 0.55)" }} />;
        })}
        {(scene.clicks ?? []).map((k, i) => {
          const p = (t - k.t) / 0.55;
          if (p < 0 || p > 1) return null;
          const r = interpolate(p, [0, 1], [10, 64], { ...clampOpts, easing: Easing.out(Easing.cubic) });
          return <div key={i} style={{ position: "absolute", left: k.x - r, top: k.y - r, width: r * 2, height: r * 2, borderRadius: 999, border: `4px solid ${AMBER}`, opacity: 1 - p }} />;
        })}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

const CalloutPill: React.FC<{ text: string; dur: number }> = ({ text, dur }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const inP = interpolate(t, [0, 0.3], [0, 1], { ...clampOpts, easing: ease });
  const outP = interpolate(t, [dur - 0.3, dur], [1, 0], { ...clampOpts, easing: ease });
  return (
    <div style={{ position: "absolute", left: 72, top: 72, opacity: Math.min(inP, outP), translate: `0px ${(1 - inP) * 14}px`, display: "flex", alignItems: "center", gap: 18, padding: "18px 30px 18px 24px", borderRadius: 999, background: "rgb(10 8 4 / 0.86)", border: "1.5px solid rgb(233 169 8 / 0.55)", boxShadow: "0 18px 48px rgb(0 0 0 / 0.45)", color: "#fff", fontFamily: "Outfit", fontWeight: 600, fontSize: 40, letterSpacing: -0.4 }}>
      <span style={{ width: 14, height: 14, borderRadius: 99, background: AMBER, boxShadow: `0 0 18px ${AMBER}` }} />
      {text}
    </div>
  );
};

const MarkSvg: React.FC<{ size: number }> = ({ size }) => (
  <svg viewBox="0 0 32 32" width={size} height={size} style={{ filter: "drop-shadow(0 4px 24px rgb(0 0 0 / 0.5))" }}>
    <path fill="#fff" fillRule="evenodd" d="M20 5.5a7 7 0 0 1 6.6 4.6L30.5 11.5l-3.8 1.5A7 7 0 0 1 22 18.4C21.3 24.6 15.6 29 7.4 29H2.5c3.2-2 5.1-4.6 5.6-7.7C8.9 12.6 13.3 5.5 20 5.5ZM21.2 11.2a1.5 1.5 0 1 0 0 .01Z" />
  </svg>
);

/** Full-frame brand cards: grain gradient, halftone and ASCII textures with the Canary mark. */
const BrandCard: React.FC<{ kind: string; dur: number; fadeIn?: boolean }> = ({ kind, dur, fadeIn }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const opacity = Math.min(fadeIn ? interpolate(t, [0, 0.35], [0, 1], clampOpts) : 1, kind === "end" ? 1 : interpolate(t, [dur - 0.3, dur], [1, 0], clampOpts));
  const rise = interpolate(t, [0, 0.6], [16, 0], { ...clampOpts, easing: ease });
  const art = kind === "title" ? "art art-dawn" : kind === "name" ? "art art-halftone" : "art art-ascii";
  return (
    <AbsoluteFill className={art} style={{ opacity, alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 28 }}>
      {kind === "end" && <div className="art-glow" style={{ position: "absolute", inset: 0 }} />}
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 26, translate: `0px ${rise}px` }}>
        <MarkSvg size={kind === "name" ? 96 : 132} />
        {kind === "title" && <div style={{ fontFamily: "Outfit", fontWeight: 600, fontSize: 112, letterSpacing: -3, color: "#fff" }}>Canary</div>}
        {kind === "name" && (
          <>
            <div style={{ fontFamily: "Outfit", fontWeight: 600, fontSize: 96, letterSpacing: -2.5, color: "#fff" }}>Timioni001</div>
            <div style={{ fontFamily: "Geist Mono", fontSize: 34, letterSpacing: 4, textTransform: "uppercase", color: "#f6ecd2" }}>Builder of Canary</div>
          </>
        )}
        {kind === "end" && (
          <>
            <div style={{ fontFamily: "Outfit", fontWeight: 600, fontSize: 96, letterSpacing: -2.5, color: "#fff" }}>Every market has a canary.</div>
            <div style={{ fontFamily: "Geist Mono", fontSize: 34, color: "#f6ecd2" }}>canary-markets.timioni1490.workers.dev</div>
            <div style={{ fontFamily: "Geist Mono", fontSize: 26, letterSpacing: 4, textTransform: "uppercase", color: "rgb(246 236 210 / 0.7)" }}>Live on Solana devnet</div>
          </>
        )}
      </div>
    </AbsoluteFill>
  );
};

const Captions: React.FC<{ captions: Caption[] }> = ({ captions }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const c = captions.find((x) => t >= x.start && t < x.end);
  if (!c) return null;
  // Bottom 15% of the frame (y >= 918): a dark semi-opaque bar, 40 px text.
  return (
    <div style={{ position: "absolute", left: 0, right: 0, bottom: 30, display: "flex", justifyContent: "center" }}>
      <div style={{ maxWidth: 1240, padding: "12px 30px", borderRadius: 14, background: "rgb(0 0 0 / 0.72)", color: "#fff", fontFamily: "Geist", fontWeight: 500, fontSize: 40, lineHeight: 1.3, textAlign: "center" }}>
        {c.lines.map((l, i) => <div key={i}>{l}</div>)}
      </div>
    </div>
  );
};

export const Pitch: React.FC = () => {
  const scenes = edl.scenes as SceneData[];
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      {scenes.map((sc) => (
        <Sequence key={sc.id} from={sc.start} durationInFrames={sc.frames} name={sc.id}>
          {sc.tail ? (
            <BrandCard kind={sc.tail} dur={sc.frames / 30} fadeIn />
          ) : (
            <>
              <Footage scene={sc} />
              {sc.vo && (
                <Sequence from={sc.vo.at} name={`${sc.id} voice`}>
                  <Audio src={staticFile(sc.vo.src)} />
                </Sequence>
              )}
              {(sc.callouts ?? []).map((c, i) => (
                <Sequence key={i} from={Math.round(c.t * 30)} durationInFrames={Math.round(c.dur * 30)} name={`callout ${c.text}`}>
                  <CalloutPill text={c.text} dur={c.dur} />
                </Sequence>
              ))}
              {(sc.cards ?? []).map((c, i) => (
                <Sequence key={`card${i}`} from={Math.round(c.t * 30)} durationInFrames={Math.round(c.dur * 30)} name={`${c.kind} card`}>
                  <BrandCard kind={c.kind} dur={c.dur} />
                </Sequence>
              ))}
            </>
          )}
        </Sequence>
      ))}
      <Captions captions={edl.captions as Caption[]} />
    </AbsoluteFill>
  );
};
