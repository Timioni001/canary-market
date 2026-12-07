import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { LandingNav } from "@/components/landing/hero";
import { ReplaySection, SurfaceExplorer } from "@/components/landing/sections-b";
import { Products, Proof } from "@/components/landing/sections-c";
import { Architecture, Comparison, Reading } from "@/components/landing/static";
import { Footer } from "@/components/footer";

export const metadata: Metadata = {
  title: "Under the hood",
  description: "Replay results, the live risk surface, the architecture, how Canary Markets compares and the program IDs to check it all on devnet.",
};

const LINKS = [
  { label: "Metrics", href: "/app/metrics" },
  { label: "Status", href: "/app/status" },
  { label: "Proof of Risk", href: "/docs/proof-of-risk" },
  { label: "Clearing and the loss waterfall", href: "/docs/clearing" },
  { label: "Litepaper", href: "/litepaper" },
];

// Everything that proves the landing page's claims, one click from Features and the footer.
export default function Protocol() {
  return (
    <>
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-bg">Skip to content</a>
      <LandingNav />
      <main id="content">
        <section className="mx-auto max-w-[1200px] px-5 pb-10 pt-16 md:pt-24">
          <p className="tag mb-4">Under the hood</p>
          <h1 className="max-w-3xl font-display text-4xl font-semibold leading-[1.05] tracking-[-0.04em] md:text-6xl">The numbers behind the canary.</h1>
          <p className="mt-5 max-w-2xl text-lg leading-relaxed text-ink-2">Replays of real failure patterns, the live risk surface, the seven programs and the IDs to check them on devnet.</p>
          <ul className="mt-8 flex flex-wrap gap-2">
            {LINKS.map((l) => (
              <li key={l.href}><Link href={l.href} className="inline-flex items-center gap-1 rounded-full border border-line px-3.5 py-1.5 text-sm text-ink-2 hover:border-line-2 hover:text-ink">{l.label} <ArrowUpRight className="size-3.5" aria-hidden /></Link></li>
            ))}
          </ul>
        </section>
        <div id="replay" className="scroll-mt-20"><ReplaySection /></div>
        <div id="surface" className="scroll-mt-20"><SurfaceExplorer /></div>
        <Architecture />
        <div id="products" className="scroll-mt-20"><Products /></div>
        <div id="comparison" className="scroll-mt-20"><Comparison /></div>
        <Proof />
        <div id="sources" className="scroll-mt-20"><Reading /></div>
      </main>
      <Footer />
    </>
  );
}
