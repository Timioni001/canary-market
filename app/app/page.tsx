import { Hero, LandingNav } from "@/components/landing/hero";
import { MarketsTable } from "@/components/landing/sections-a";
import { ProtectCalc, ReplaySection, SurfaceExplorer } from "@/components/landing/sections-b";
import { Products, Proof } from "@/components/landing/sections-c";
import { Footer } from "@/components/footer";
import { Architecture, BuiltWith, ClosingCta, Comparison, Faq, HowItWorks, Principles, Problem, Reading } from "@/components/landing/static";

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
