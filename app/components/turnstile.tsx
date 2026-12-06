"use client";

// Cloudflare Turnstile, rendered explicitly (developers.cloudflare.com/
// turnstile/get-started/client-side-rendering). The script loads only when a
// widget mounts. The token goes to the API Worker, which redeems it once.

import { useEffect, useRef } from "react";
import { useTheme } from "next-themes";
import { TURNSTILE_SITE_KEY } from "@/lib/api";

interface TurnstileApi {
  render(el: HTMLElement, options: Record<string, unknown>): string;
  remove(id: string): void;
}
declare global { interface Window { turnstile?: TurnstileApi } }

let script: Promise<void> | null = null;
function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  script ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => { script = null; reject(new Error("Turnstile failed to load")); };
    document.head.appendChild(s);
  });
  return script;
}

/** Calls onToken with a fresh token, or null when it expires or fails. */
export function Turnstile({ action, onToken }: { action: string; onToken: (token: string | null) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const cb = useRef(onToken);
  cb.current = onToken;
  const { resolvedTheme } = useTheme();
  const theme = resolvedTheme === "dark" ? "dark" : "light";
  useEffect(() => {
    let id: string | undefined;
    let alive = true;
    loadScript()
      .then(() => {
        if (!alive || !el.current || !window.turnstile) return;
        id = window.turnstile.render(el.current, {
          sitekey: TURNSTILE_SITE_KEY,
          action,
          theme,
          size: "flexible",
          callback: (t: string) => cb.current(t),
          "expired-callback": () => cb.current(null),
          "error-callback": () => cb.current(null),
        });
      })
      .catch(() => cb.current(null));
    return () => {
      alive = false;
      if (id) window.turnstile?.remove(id);
    };
  }, [action, theme]);
  return <div ref={el} className="min-h-[65px] w-full" />;
}
