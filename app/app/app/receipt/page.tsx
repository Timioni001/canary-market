"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { PageHead } from "@/components/shell";
import { ReceiptView } from "@/components/receipts";

function FromQuery() {
  const sig = useSearchParams().get("sig") ?? "";
  return <ReceiptView sig={sig} />;
}

export default function ReceiptPage() {
  return (
    <>
      <PageHead tag="Receipt" title="Why this account was liquidated.">
        Every liquidation records the account&apos;s health at the trading price and at the independent reference price. This page reads it straight from the transaction on devnet. Anyone with the link can check it.
      </PageHead>
      <Suspense fallback={<div className="h-80 animate-pulse rounded-[var(--radius-card)] bg-surface-2 motion-reduce:animate-none" />}>
        <FromQuery />
      </Suspense>
    </>
  );
}
