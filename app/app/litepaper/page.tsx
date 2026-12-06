import type { Metadata } from "next";
import { DocsFrame, Prose } from "@/components/docs-frame";
import { PrintButton } from "@/components/print-button";
import { allDocs, getDoc } from "@/lib/docs";

export const metadata: Metadata = { title: "Litepaper", description: "Canary Markets: perpetual futures that price the risk of their own price feed failing." };

export default function Litepaper() {
  const doc = getDoc("litepaper")!;
  return (
    <DocsFrame docs={allDocs()} active="litepaper" doc={doc}>
      <div className="float-right mb-4 ml-4 print:hidden"><PrintButton /></div>
      <Prose html={doc.html} />
    </DocsFrame>
  );
}
