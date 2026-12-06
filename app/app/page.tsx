import { Hero, LandingNav } from "@/components/landing/hero";
import { BuiltWith, MarketsTable, Problem } from "@/components/landing/sections-a";
import { HowItWorks, ProtectCalc, ReplaySection, SurfaceExplorer } from "@/components/landing/sections-b";
import { Architecture, ClosingCta, Comparison, Faq, Footer, Principles, Products, Proof, Reading } from "@/components/landing/sections-c";

export default function Landing() {
  return (
    <>
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-bg">Skip to content</a>
      <LandingNav />
      <main id="content">
        <Hero />
        <MarketsTable />
        <BuiltWith />
        <Problem />
        <HowItWorks />
        <SurfaceExplorer />
        <ReplaySection />
        <ProtectCalc />
        <Products />
        <Architecture />
        <Principles />
        <Comparison />
        <Proof />
        <Faq />
        <Reading />
        <ClosingCta />
      </main>
      <Footer />
    </>
  );
}
