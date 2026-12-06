"use client";

// The chart library is canvas-heavy, so it loads only when a chart comes
// within a screen of the viewport. The wrapper reserves the chart's exact
// height, so nothing shifts when it arrives.

import dynamic from "next/dynamic";
import { useEffect, useRef, useState, type ComponentProps } from "react";

const Placeholder = () => <div className="h-full w-full animate-pulse rounded-lg bg-surface-2 motion-reduce:animate-none" />;

const Inner = dynamic(() => import("./chart").then((m) => m.TimeChart), { ssr: false, loading: Placeholder });

export function TimeChart(props: ComponentProps<typeof Inner>) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      setNear(true);
      io.disconnect();
    }, { rootMargin: "100% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} style={{ height: props.height ?? 280 }}>
      {near ? <Inner {...props} /> : <Placeholder />}
    </div>
  );
}
