import type { MetadataRoute } from "next";
import { allDocs } from "@/lib/docs";
import { SITE_URL } from "@/lib/site";

export const dynamic = "force-static";

const PAGES = ["", "/docs", "/litepaper", "/protocol", "/app/trade", "/app/markets", "/app/instinct", "/app/protect", "/app/vault", "/app/risk", "/app/replay", "/app/metrics", "/app/status", "/legal/risk", "/legal/terms"];

export default function sitemap(): MetadataRoute.Sitemap {
  return [...PAGES, ...allDocs().map((d) => `/docs/${d.slug}`)].map((p) => ({ url: `${SITE_URL}${p}` }));
}
