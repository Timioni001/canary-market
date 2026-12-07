"use client";

import { PageHead } from "@/components/shell";
import { ExitFlow } from "@/components/desert";

export default function Exit() {
  return (
    <>
      <PageHead tag="Desert Mode" title="Take your money out, on your own.">
        If every keeper stops, the exchange can be switched to withdraw-only by anyone. Positions settle at the reference price and each trader withdraws with a transaction built right here in the browser. No keeper, server or indexer is involved.
      </PageHead>
      <ExitFlow />
    </>
  );
}
