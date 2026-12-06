"use client";

// Thin wrapper over lightweight-charts v5 for time series.

import { useEffect, useRef } from "react";
import { useTheme } from "next-themes";
import { createChart, LineSeries, AreaSeries, ColorType, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";

export interface SeriesSpec {
  id: string;
  points: { t: number; v: number }[];
  /** A CSS custom property such as "--ink", or any CSS colour. */
  color: string;
  kind?: "line" | "area";
  width?: 1 | 2 | 3;
  scale?: "left" | "right";
  dashed?: boolean;
  /** Show the latest value on the price axis. Default true. */
  lastValue?: boolean;
  /** Decimal places on the price axis. Default 2. */
  precision?: number;
}

/** Resolve "--token" to the current theme's value; canvas charts can't read CSS vars. */
function css(color: string): string {
  if (!color.startsWith("--") || typeof document === "undefined") return color;
  return getComputedStyle(document.documentElement).getPropertyValue(color).trim() || "#888888";
}

/** rgba() from a hex colour, for area fills. */
function alpha(hex: string, a: number): string {
  const h = hex.replace("#", "");
  if (h.length !== 6) return hex;
  return `rgba(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)}, ${a})`;
}

function themeOptions() {
  const line = css("--line"), line2 = css("--line-2"), ink3 = css("--ink-3"), s3 = css("--surface-3");
  return {
    layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: ink3 },
    grid: { vertLines: { color: line }, horzLines: { color: line } },
    rightPriceScale: { borderColor: line },
    leftPriceScale: { borderColor: line },
    timeScale: { borderColor: line },
    crosshair: { vertLine: { color: line2, labelBackgroundColor: s3 }, horzLine: { color: line2, labelBackgroundColor: s3 } },
  };
}

// Replays start at t=0; anchor them to a fixed epoch so the axis shows clock times.
const EPOCH = 1_765_000_000;

export function TimeChart({ series, height = 280, percent = false }: { series: SeriesSpec[]; height?: number; percent?: boolean }) {
  const { resolvedTheme } = useTheme();
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const handles = useRef(new Map<string, ISeriesApi<"Line"> | ISeriesApi<"Area">>());

  useEffect(() => {
    if (!el.current) return;
    const t = themeOptions();
    const c = createChart(el.current, {
      height,
      autoSize: true,
      layout: { ...t.layout, fontFamily: `${getComputedStyle(document.documentElement).getPropertyValue("--font-geist-mono") || "ui-monospace"}, monospace`, fontSize: 11, attributionLogo: false },
      grid: t.grid,
      rightPriceScale: t.rightPriceScale,
      leftPriceScale: { ...t.leftPriceScale, visible: series.some((s) => s.scale === "left") },
      timeScale: { ...t.timeScale, timeVisible: true, secondsVisible: false },
      crosshair: t.crosshair,
      localization: percent ? { priceFormatter: (p: number) => `${(p * 100).toFixed(0)}` } : undefined,
    });
    chart.current = c;
    const map = handles.current;
    return () => {
      map.clear();
      c.remove();
      chart.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [height, percent]);

  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    for (const s of series) {
      let h = handles.current.get(s.id);
      if (!h) {
        const common = { priceScaleId: s.scale ?? "right", lineWidth: s.width ?? 2, lastValueVisible: s.lastValue ?? true, priceLineVisible: false, lineStyle: s.dashed ? 2 : 0 } as const;
        h =
          s.kind === "area"
            ? c.addSeries(AreaSeries, { ...common, lineColor: css(s.color), topColor: alpha(css(s.color), 0.18), bottomColor: alpha(css(s.color), 0) })
            : c.addSeries(LineSeries, { ...common, color: css(s.color) });
        handles.current.set(s.id, h);
      }
      // Applied on every update: the same series can switch to a coin of another size.
      if (s.precision !== undefined) h.applyOptions({ priceFormat: { type: "price", precision: s.precision, minMove: 10 ** -s.precision } });
      h.setData(s.points.map((p) => ({ time: (EPOCH + Math.round(p.t)) as UTCTimestamp, value: p.v })));
    }
    c.timeScale().fitContent();
  }, [series]);

  // Re-colour on theme change without rebuilding the chart.
  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    const t = themeOptions();
    c.applyOptions({ layout: t.layout, grid: t.grid, rightPriceScale: t.rightPriceScale, leftPriceScale: t.leftPriceScale, timeScale: t.timeScale, crosshair: t.crosshair });
    for (const s of series) {
      const h = handles.current.get(s.id);
      if (!h) continue;
      if (s.kind === "area") (h as ISeriesApi<"Area">).applyOptions({ lineColor: css(s.color), topColor: alpha(css(s.color), 0.18), bottomColor: alpha(css(s.color), 0) });
      else (h as ISeriesApi<"Line">).applyOptions({ color: css(s.color) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedTheme]);

  return <div ref={el} style={{ height }} className="w-full" />;
}
