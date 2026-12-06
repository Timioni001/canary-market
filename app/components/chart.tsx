"use client";

// Thin wrapper over lightweight-charts v5 for time series.

import { useEffect, useRef } from "react";
import { createChart, LineSeries, AreaSeries, ColorType, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";

export interface SeriesSpec {
  id: string;
  points: { t: number; v: number }[];
  color: string;
  kind?: "line" | "area";
  width?: 1 | 2 | 3;
  scale?: "left" | "right";
  dashed?: boolean;
}

// Replays start at t=0; anchor them to a fixed epoch so the axis shows clock times.
const EPOCH = 1_765_000_000;

export function TimeChart({ series, height = 280, percent = false }: { series: SeriesSpec[]; height?: number; percent?: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const handles = useRef(new Map<string, ISeriesApi<"Line"> | ISeriesApi<"Area">>());

  useEffect(() => {
    if (!el.current) return;
    const c = createChart(el.current, {
      height,
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#909099", fontFamily: `${getComputedStyle(document.documentElement).getPropertyValue("--font-geist-mono") || "ui-monospace"}, monospace`, fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: "#18181b" }, horzLines: { color: "#18181b" } },
      rightPriceScale: { borderColor: "#232327" },
      leftPriceScale: { borderColor: "#232327", visible: series.some((s) => s.scale === "left") },
      timeScale: { borderColor: "#232327", timeVisible: true, secondsVisible: false },
      crosshair: { vertLine: { color: "#3f3f46", labelBackgroundColor: "#27272a" }, horzLine: { color: "#3f3f46", labelBackgroundColor: "#27272a" } },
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
        const common = { priceScaleId: s.scale ?? "right", lineWidth: s.width ?? 2, lastValueVisible: true, priceLineVisible: false, lineStyle: s.dashed ? 2 : 0 } as const;
        h =
          s.kind === "area"
            ? c.addSeries(AreaSeries, { ...common, lineColor: s.color, topColor: s.color + "40", bottomColor: s.color + "00" })
            : c.addSeries(LineSeries, { ...common, color: s.color });
        handles.current.set(s.id, h);
      }
      h.setData(s.points.map((p) => ({ time: (EPOCH + Math.round(p.t)) as UTCTimestamp, value: p.v })));
    }
    c.timeScale().fitContent();
  }, [series]);

  return <div ref={el} style={{ height }} className="w-full" />;
}
