"use client";

import { useChainLive } from "@/lib/indexer";
import { Chip } from "./ui";

/** Where the numbers on screen come from: live devnet state or the simulator. */
export function SourceChip() {
  const { source } = useChainLive();
  return source === "chain" ? <Chip tone="info" live>Devnet · live</Chip> : <Chip tone="test">Devnet · simulation</Chip>;
}
