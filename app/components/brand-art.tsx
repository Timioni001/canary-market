// Brand art tiles: a textured panel with the Canary mark centred. Pure CSS
// (see .art in globals.css), rendered on the server, no JavaScript.

import type { ReactNode } from "react";
import { Mark } from "./shell-mark";

export type ArtKind = "dawn" | "halftone" | "ascii";

export function Art({ kind, className = "", mark = true, children }: { kind: ArtKind; className?: string; mark?: boolean; children?: ReactNode }) {
  return (
    <div className={`art art-${kind} ${className}`} aria-hidden={children ? undefined : true}>
      {mark && <div className="absolute inset-0 grid place-items-center"><Mark className="size-[38%] max-h-16 max-w-16 drop-shadow-[0_2px_12px_rgb(0_0_0/0.45)]" /></div>}
      {children}
    </div>
  );
}
