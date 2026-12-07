import { Hero, LandingNav } from "@/components/landing/hero";
import { LiveMarkets } from "@/components/landing/markets";
import { ProblemTimeline } from "@/components/landing/problem";
import { ShieldCalc } from "@/components/landing/shield-calc";
import { Builders, Faq, Features, FinalCta, HowItWorks } from "@/components/landing/blocks";
import { Footer } from "@/components/footer";

// Nine sections, one goal: Launch app. The page sells; the app and docs prove.
// Replays, the risk surface, architecture, comparison and program IDs live on
// /protocol, linked from Features and the footer.
export default function Landing() {
  return (
    <>
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-bg">Skip to content</a>
      <LandingNav />
      <main id="content">
        <Hero />
        <LiveMarkets />
        <ProblemTimeline />
        <HowItWorks />
        <ShieldCalc />
        <Features />
        <Builders />
        <Faq />
        <FinalCta />
      </main>
      <Footer />
    </>
  );
}
