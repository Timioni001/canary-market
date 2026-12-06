"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui-kit/dialog";
import { sampleAt, useLive } from "@/lib/live";
import { matches } from "@/lib/catalog";
import { fmtPrice } from "@/lib/format";

/** Rows rendered at once; typing narrows the rest. */
const SHOWN = 60;

/** The current market as a button that opens a searchable list of every market. */
export function MarketPicker({ current, href = (s) => `/app/trade?m=${s}` }: { current: string; href?: (symbol: string) => string }) {
  const { catalog, idx, scaleOf } = useLive();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const found = useMemo(() => catalog.filter((m) => matches(m, query)), [catalog, query]);
  const go = (symbol: string) => {
    setOpen(false);
    router.push(href(symbol));
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQuery(""); }}>
      <button type="button" onClick={() => setOpen(true)} className="pill-line font-mono text-xs" aria-haspopup="dialog">
        {current}
        <ChevronDown className="size-4" aria-hidden />
        <span className="sr-only">, change market</span>
      </button>
      <DialogContent className="gap-0 p-0 sm:max-w-md">
        <DialogHeader className="border-b border-line p-4">
          <DialogTitle>Choose a market</DialogTitle>
          <DialogDescription>{catalog.length} markets with live prices.</DialogDescription>
          <label className="relative mt-3 block">
            <span className="sr-only">Search markets</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <input type="search" autoFocus className="field pl-9 font-sans" placeholder="Search by ticker or name" value={query}
              onChange={(e) => setQuery(e.target.value)} autoComplete="off" spellCheck={false}
              onKeyDown={(e) => { if (e.key === "Enter" && found[0]) { e.preventDefault(); go(found[0].symbol); } }} />
          </label>
        </DialogHeader>
        <ul className="max-h-[min(60vh,480px)] overflow-y-auto py-1" aria-label="Markets">
          {found.slice(0, SHOWN).map((m) => (
            <li key={m.symbol}>
              <Link href={href(m.symbol)} onClick={() => setOpen(false)} aria-current={m.symbol === current ? "page" : undefined}
                className={`flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-surface-2 ${m.symbol === current ? "bg-surface-2" : ""}`}>
                <span className="min-w-0">
                  <span className="block font-display text-sm font-semibold">{m.symbol}</span>
                  <span className="block truncate text-xs text-ink-3">{m.name}</span>
                </span>
                <span className="font-mono text-sm">${fmtPrice(sampleAt(m, idx).trading * scaleOf(m))}</span>
              </Link>
            </li>
          ))}
          {found.length === 0 && <li className="px-4 py-8 text-center text-sm text-ink-2">No market matches &ldquo;{query.trim()}&rdquo;.</li>}
          {found.length > SHOWN && <li className="px-4 py-3 text-center text-xs text-ink-3">{found.length - SHOWN} more. Keep typing to narrow the list.</li>}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
