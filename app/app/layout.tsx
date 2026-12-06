import type { Metadata, Viewport } from "next";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/outfit";
import "./globals.css";
import { Providers } from "@/components/providers";

const SITE = process.env.NEXT_PUBLIC_SITE_URL || "https://canary-markets.vercel.app";

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: { default: "Canary Markets: see oracle failure before it happens", template: "%s · Canary Markets" },
  description:
    "Canary Markets pairs every perpetual market with prediction markets that price the risk of its own price feed failing. The exchange reads those odds in real time and adjusts leverage before traders and liquidity providers get hurt.",
  openGraph: { type: "website", siteName: "Canary Markets", images: [{ url: "/og.png", width: 1200, height: 630, alt: "Canary Markets: see oracle failure before it happens." }] },
  twitter: { card: "summary_large_image" },
  icons: { icon: "/icon.svg" },
};

export const viewport: Viewport = { themeColor: "#09090b", colorScheme: "dark" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
