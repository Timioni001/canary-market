"use client";

import type { ReactNode } from "react";
import { CircleCheck, TriangleAlert, OctagonAlert, CircleSlash, type LucideIcon } from "lucide-react";
import { STATES, THRESHOLDS, HORIZONS, horizonLabel, thresholdLabel } from "@/lib/replay";

/** Grayscale severity per risk state, for text, fills and strokes. */
export const STATE_TEXT = ["text-sev-0", "text-sev-1", "text-sev-2", "text-sev-3"] as const;
export const STATE_FILL = ["bg-sev-0", "bg-sev-1", "bg-sev-2", "bg-sev-3"] as const;
export const STATE_STROKE = ["var(--color-sev-0)", "var(--color-sev-1)", "var(--color-sev-2)", "var(--color-sev-3)"] as const;
const toneText = { ok: "text-ok", warn: "text-warn", err: "text-err", halt: "text-halt", info: "text-info", test: "text-test", muted: "text-ink-3" };
const toneBg = { ok: "bg-ok-bg", warn: "bg-warn-bg", err: "bg-err-bg", halt: "bg-err-bg", info: "bg-info-bg", test: "bg-test-bg", muted: "bg-surface-3" };
export type Tone = keyof typeof toneText;

export function Chip({ tone = "muted", children, live = false }: { tone?: Tone; children: ReactNode; live?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-[11px] uppercase tracking-[0.06em] ${toneText[tone]} ${toneBg[tone]}`}>
      <span className={`size-1.5 rounded-full bg-current ${live ? "animate-live" : ""}`} />
      {children}
    </span>
  );
}

/** Risk states never rely on colour alone: each has an icon and a label. */
export const STATE_ICON: LucideIcon[] = [CircleCheck, TriangleAlert, OctagonAlert, CircleSlash];

/** Normal is an outline, Elevated a light fill, Critical mid-gray, Halted solid ink with a ring. */
export function StateBadge({ state, live = false }: { state: number; live?: boolean }) {
  const s = Math.max(0, Math.min(3, state | 0));
  const Icon = STATE_ICON[s];
  return (
    <span className={`state state-${s}`}>
      <Icon className={`size-3.5 ${live && s > 0 ? "animate-pulse motion-reduce:animate-none" : ""}`} aria-hidden strokeWidth={2.2} />
      {STATES[s] ?? "Unknown"}
    </span>
  );
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: Tone }) {
  return (
    <div className="min-w-0">
      <div className="tag-plain">{label}</div>
      <div className={`mt-1.5 truncate font-display text-2xl font-semibold tracking-tight num ${tone ? toneText[tone] : ""}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-ink-3">{sub}</div>}
    </div>
  );
}

export function Card({ title, right, children, className = "" }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card p-5 ${className}`}>
      {(title || right) && (
        <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
          {typeof title === "string" ? <h2 className="tag">{title}</h2> : title}
          {right}
        </header>
      )}
      {children}
    </section>
  );
}

/** Risk score dial: an arc filled to the score, darker as the state gets more severe. */
export function ScoreRing({ score, state, size = 120 }: { score: number; state: number; size?: number }) {
  const r = size / 2 - 8;
  const c = 2 * Math.PI * r;
  const arc = 0.75;
  const fill = Math.max(0, Math.min(1, score)) * arc;
  const color = STATE_STROKE[Math.max(0, Math.min(3, state | 0))];
  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-[225deg]" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-surface-3)" strokeWidth="7" strokeDasharray={`${c * arc} ${c}`} strokeLinecap="round" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth="7" strokeDasharray={`${c * fill} ${c}`} strokeLinecap="round" style={{ transition: "stroke-dasharray .6s var(--ease-snap)" }} />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">
        <div>
          <div className="font-display text-3xl font-semibold num leading-none">{Math.round(score * 100)}</div>
          <div className="tag-plain mt-1">risk score</div>
        </div>
      </div>
    </div>
  );
}

/** Fill for a canary probability: grayscale, denser as the odds rise. */
export function heat(p: number): string {
  // Grayscale intensity: ink mixed into the page, capped so ink text stays AA.
  return `color-mix(in srgb, var(--ink) ${Math.round(4 + Math.min(1, p) * 32)}%, transparent)`;
}

/** The term structure: thresholds down, horizons across. */
export function Heatmap({ surface, depth, compact = false, onPick, picked }: { surface: number[]; depth?: number[]; compact?: boolean; onPick?: (i: number) => void; picked?: number }) {
  if (compact) {
    return (
      <div className="grid grid-cols-3 gap-0.5" role="img" aria-label="Canary term structure">
        {surface.map((p, k) => (
          <div key={k} className="size-3.5 rounded-[3px]" style={{ background: heat(p) }} title={`${Math.round(p * 100)}%`} />
        ))}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-[auto_repeat(3,1fr)] gap-1.5 text-sm">
      <div />
      {HORIZONS.map((h) => (
        <div key={h} className="tag-plain pb-1 text-center">within {horizonLabel(h)}</div>
      ))}
      {THRESHOLDS.map((th, i) => (
        <Row key={th} label={`> ${thresholdLabel(th)}`}>
          {HORIZONS.map((_, j) => {
            const k = i * 3 + j;
            const p = surface[k] ?? 0;
            const thin = depth ? depth[k] < 2000 : false;
            return (
              <button
                key={k}
                onClick={() => onPick?.(k)}
                aria-pressed={picked === k}
                className={`group relative rounded-xl border px-3 py-4 text-left transition-colors ${picked === k ? "border-ink" : "border-transparent hover:border-line-2"}`}
                style={{ background: heat(p) }}
              >
                <div className="font-display text-xl font-semibold num">{(p * 100).toFixed(1)}%</div>
                {depth && <div className="mt-0.5 font-mono text-[10px] text-ink">{thin ? "thin · " : ""}depth ${Math.round(depth[k] / 1000)}k</div>}
              </button>
            );
          })}
        </Row>
      ))}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <div className="tag-plain flex items-center pr-2">{label}</div>
      {children}
    </>
  );
}

export function Spark({ values, width = 120, height = 32, tone = "info", className }: { values: number[]; width?: number; height?: number; tone?: Tone; className?: string }) {
  if (values.length < 2) return <svg width={width} height={height} />;
  const lo = Math.min(...values), hi = Math.max(...values);
  const span = hi - lo || 1;
  const d = values.map((v, k) => `${k ? "L" : "M"}${((k / (values.length - 1)) * width).toFixed(1)},${(height - 2 - ((v - lo) / span) * (height - 4)).toFixed(1)}`).join("");
  return (
    <svg width={width} height={height} className={className ?? toneText[tone]} aria-hidden>
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function Delta({ v, invert = false, suffix = "" }: { v: number; invert?: boolean; suffix?: string }) {
  const good = invert ? v < 0 : v > 0;
  if (Math.abs(v) < 1e-9) return <span className="text-ink-3">0{suffix}</span>;
  return <span className={good ? "text-ok" : "text-err"}>{v > 0 ? "+" : ""}{v.toFixed(2)}{suffix}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="grid min-h-40 place-items-center text-sm text-ink-3">{children}</div>;
}

/** Placeholder while the live stream loads. */
export function PageSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading" className="space-y-4">
      <div className="h-8 w-48 animate-pulse rounded bg-surface-3 motion-reduce:animate-none" />
      <div className="h-12 w-80 max-w-full animate-pulse rounded bg-surface-3 motion-reduce:animate-none" />
      <div className="grid gap-4 md:grid-cols-2">
        <div className="h-64 animate-pulse rounded-[var(--radius-card)] bg-surface-2 motion-reduce:animate-none" />
        <div className="h-64 animate-pulse rounded-[var(--radius-card)] bg-surface-2 motion-reduce:animate-none" />
      </div>
    </div>
  );
}
