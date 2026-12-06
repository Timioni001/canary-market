// Shared landing section frame. Server component: no client JavaScript.

import type { ReactNode } from "react";

export function Section({ id, eyebrow, title, children, intro }: { id?: string; eyebrow: string; title: string; intro?: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 border-t border-line">
      <div className="mx-auto max-w-[1200px] px-5 py-20 md:py-24">
        <p className="tag mb-4">{eyebrow}</p>
        <h2 className="max-w-3xl font-display text-3xl font-semibold tracking-[-0.03em] md:text-5xl">
          {title.split("|")[0]}
          {title.includes("|") && <span className="text-ink-3">{title.split("|")[1]}</span>}
        </h2>
        {intro && <p className="mt-4 max-w-2xl text-[17px] leading-relaxed text-ink-2">{intro}</p>}
        <div className="mt-12">{children}</div>
      </div>
    </section>
  );
}
