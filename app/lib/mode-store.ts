// Stored choice between Simple Mode and Pro Mode (U5). Kept apart from the
// React provider in mode.tsx so the rule is unit-tested under Node.

export type Mode = "simple" | "pro";
export const MODE_KEY = "canary:mode";

/** Reads a stored choice; anything else (first visit, storage blocked) is Simple. */
export function parseMode(v: string | null | undefined): Mode {
  return v === "pro" ? "pro" : "simple";
}
