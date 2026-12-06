import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocsFrame, Prose } from "@/components/docs-frame";
import { allDocs, getDoc } from "@/lib/docs";

export function generateStaticParams() {
  return allDocs().map((d) => ({ slug: d.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const doc = getDoc((await params).slug);
  return doc ? { title: `${doc.title} · Docs`, description: doc.summary } : {};
}

export default async function DocPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const docs = allDocs();
  const doc = getDoc(slug);
  if (!doc || slug === "litepaper") notFound();
  const i = docs.findIndex((d) => d.slug === slug);
  const prev = docs[i - 1], next = docs[i + 1];
  return (
    <DocsFrame docs={docs} active={slug} doc={doc}>
      <Prose html={doc.html} />
      <nav className="mt-16 grid gap-3 border-t border-line pt-6 sm:grid-cols-2" aria-label="Previous and next page">
        {prev ? <a href={`/docs/${prev.slug}`} className="rounded-2xl border border-line p-4 hover:border-ink"><span className="text-xs text-ink-3">Previous</span><span className="mt-1 block font-medium">{prev.title}</span></a> : <span />}
        {next && <a href={`/docs/${next.slug}`} className="rounded-2xl border border-line p-4 text-right hover:border-ink"><span className="text-xs text-ink-3">Next</span><span className="mt-1 block font-medium">{next.title}</span></a>}
      </nav>
    </DocsFrame>
  );
}
