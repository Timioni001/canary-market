// Shared frame for the docs and the litepaper: a slim header, a sidebar of
// pages and the article. Server component: no client JavaScript beyond the
// theme toggle.

import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { Mark } from "@/components/shell-mark";
import { ThemeToggle } from "@/components/theme";
import { REPO } from "@/lib/site";
import type { Doc } from "@/lib/docs";

export function DocsHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-bg/90 backdrop-blur print:hidden">
      <div className="mx-auto flex h-14 max-w-[1200px] items-center gap-4 px-4 md:px-6">
        <Link href="/" className="flex items-center gap-2" aria-label="Canary Markets home">
          <Mark className="size-7" />
          <span className="font-display text-[17px] font-semibold tracking-tight">Canary</span>
        </Link>
        <span className="text-ink-3" aria-hidden>/</span>
        <Link href="/docs" className="text-sm font-medium">Docs</Link>
        <nav className="ml-auto flex items-center gap-1 text-sm" aria-label="Docs">
          <Link href="/litepaper" className="hidden rounded-full px-3 py-1.5 text-ink-2 hover:text-ink sm:inline">Litepaper</Link>
          <a href={REPO} target="_blank" rel="noreferrer" className="hidden items-center gap-1 rounded-full px-3 py-1.5 text-ink-2 hover:text-ink sm:inline-flex">GitHub <ArrowUpRight className="size-3.5" aria-hidden /></a>
          <ThemeToggle />
          <Link href="/app" className="pill-ink ml-1">Launch app</Link>
        </nav>
      </div>
    </header>
  );
}

export function DocsFrame({ docs, active, doc, children }: { docs: Doc[]; active?: string; doc?: Doc; children: ReactNode }) {
  return (
    <div className="min-h-dvh">
      <a href="#article" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-bg">Skip to content</a>
      <DocsHeader />
      <div className="mx-auto grid max-w-[1200px] grid-cols-[minmax(0,1fr)] gap-10 px-4 pb-24 pt-8 print:block print:p-0 md:px-6 lg:grid-cols-[220px_minmax(0,1fr)] xl:grid-cols-[220px_minmax(0,1fr)_200px]">
        <nav aria-label="Pages" className="min-w-0 print:hidden lg:sticky lg:top-20 lg:self-start">
          <ul className="flex gap-1 overflow-x-auto pb-2 lg:block lg:space-y-0.5 lg:overflow-visible lg:pb-0">
            {docs.map((d) => (
              <li key={d.slug} className="shrink-0">
                <Link href={`/docs/${d.slug}`} aria-current={active === d.slug ? "page" : undefined}
                  className={`block whitespace-nowrap rounded-xl px-3 py-2 text-sm transition-colors ${active === d.slug ? "bg-surface-3 font-medium text-ink" : "text-ink-2 hover:text-ink"}`}>
                  {d.title}
                </Link>
              </li>
            ))}
            <li className="shrink-0 lg:mt-3 lg:border-t lg:border-line lg:pt-3">
              <Link href="/litepaper" aria-current={active === "litepaper" ? "page" : undefined}
                className={`block whitespace-nowrap rounded-xl px-3 py-2 text-sm transition-colors ${active === "litepaper" ? "bg-surface-3 font-medium text-ink" : "text-ink-2 hover:text-ink"}`}>
                Litepaper
              </Link>
            </li>
          </ul>
        </nav>
        <main id="article" className="min-w-0">{children}</main>
        {doc && doc.toc.length > 1 && (
          <aside className="hidden xl:block xl:sticky xl:top-20 xl:self-start" aria-label="On this page">
            <p className="mb-3 text-xs font-medium text-ink-3">On this page</p>
            <ul className="space-y-2 border-l border-line text-sm">
              {doc.toc.map((t) => (
                <li key={t.id}><a href={`#${t.id}`} className="-ml-px block border-l border-transparent pl-3 text-ink-2 hover:border-ink hover:text-ink">{t.text}</a></li>
              ))}
            </ul>
          </aside>
        )}
      </div>
    </div>
  );
}

export function Prose({ html }: { html: string }) {
  return <article className="prose-canary" dangerouslySetInnerHTML={{ __html: html }} />;
}
