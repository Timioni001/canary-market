import type { Metadata } from "next";
import Link from "next/link";
import { DocsFrame } from "@/components/docs-frame";
import { allDocs } from "@/lib/docs";

export const metadata: Metadata = { title: "Docs", description: "How Canary Markets works: canaries, the risk engine, protection, architecture and the Risk API." };

export default function DocsIndex() {
  const docs = allDocs();
  return (
    <DocsFrame docs={docs}>
      <h1 className="font-display text-4xl font-semibold tracking-[-0.035em] md:text-5xl">Docs</h1>
      <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-ink-2">How Canary Markets works, from your first trade to the math behind the risk engine.</p>
      <ul className="mt-10 grid gap-4 sm:grid-cols-2">
        {docs.map((d) => (
          <li key={d.slug}>
            <Link href={`/docs/${d.slug}`} className="card block h-full p-5 transition-colors hover:border-ink">
              <h2 className="font-display text-lg font-semibold">{d.title}</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-ink-2">{d.summary}</p>
            </Link>
          </li>
        ))}
        <li className="sm:col-span-2">
          <Link href="/litepaper" className="card block p-5 transition-colors hover:border-ink">
            <h2 className="font-display text-lg font-semibold">Litepaper</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-2">The problem, the mechanism, the risk model, settlement, why Solana, business model and roadmap, in four pages.</p>
          </Link>
        </li>
      </ul>
    </DocsFrame>
  );
}
