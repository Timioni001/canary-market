"use client";

// The chart library is canvas-heavy, so it loads only when a chart comes
// within a screen of the viewport and the page has finished loading. The wrapper reserves the chart's exact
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
    // Wait for the load event and an idle moment, so the first draw never
    // competes with the page's own start-up on a phone.
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
    const start = () => (w.requestIdleCallback ? w.requestIdleCallback(() => io.observe(el), { timeout: 2000 }) : setTimeout(() => io.observe(el), 300));
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
    return () => { io.disconnect(); window.removeEventListener("load", start); };
  }, []);
  return (
    <div ref={ref} style={{ height: props.height ?? 280 }}>
      {near ? <Inner {...props} /> : <Placeholder />}
    </div>
  );
}
