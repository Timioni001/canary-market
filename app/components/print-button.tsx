"use client";

import { Download } from "lucide-react";

/** Opens the browser's print dialog; the litepaper has print styles, so "Save as PDF" gives a clean document. */
export function PrintButton() {
  return (
    <button type="button" onClick={() => window.print()} className="pill-line">
      <Download className="size-4" aria-hidden /> Save as PDF
    </button>
  );
}
