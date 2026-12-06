"use client";

// Reveals its children when they scroll into view, using CSS transitions on
// `.reveal-item` and `.reveal-word` (see globals.css). The server HTML is
// fully visible: only content that starts below the fold is hidden, after
// hydration and while off screen, so nothing flashes and readers without
// JavaScript or with reduced motion see everything in place.

import { useEffect, useRef, type ReactNode } from "react";

export function Reveal({ children, className, amount = 0.2 }: { children: ReactNode; className?: string; amount?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (el.getBoundingClientRect().top < window.innerHeight) return;
    el.dataset.reveal = "hidden";
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return;
      el.dataset.reveal = "shown";
      io.disconnect();
    }, { threshold: amount });
    io.observe(el);
    return () => io.disconnect();
  }, [amount]);
  return <div ref={ref} className={className}>{children}</div>;
}
