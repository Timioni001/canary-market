"use client";

// The chart library is canvas-heavy, so it loads after the page is interactive.
// The wrapper reserves the chart's exact height, so nothing shifts when it arrives.

import dynamic from "next/dynamic";
import type { ComponentProps } from "react";

const Inner = dynamic(() => import("./chart").then((m) => m.TimeChart), {
  ssr: false,
  loading: () => <div className="h-full w-full animate-pulse rounded-lg bg-surface-2 motion-reduce:animate-none" />,
});

export function TimeChart(props: ComponentProps<typeof Inner>) {
  return (
    <div style={{ height: props.height ?? 280 }}>
      <Inner {...props} />
    </div>
  );
}
