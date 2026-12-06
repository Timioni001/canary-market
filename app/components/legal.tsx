import type { ReactNode } from "react";
import { LandingNav } from "@/components/landing/hero";
import { Footer } from "@/components/footer";

export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <>
      <LandingNav />
      <main id="content" className="mx-auto max-w-[720px] px-5 py-20">
        <p className="tag-plain">Legal · updated {updated}</p>
        <h1 className="mt-3 font-display text-4xl font-semibold tracking-[-0.03em] md:text-5xl">{title}</h1>
        <div className="mt-8 space-y-5 text-[15px] leading-relaxed text-ink-2 [&_h2]:mt-10 [&_h2]:font-display [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-ink">{children}</div>
      </main>
      <Footer />
    </>
  );
}
