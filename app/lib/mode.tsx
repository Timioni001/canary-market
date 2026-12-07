"use client";

// Simple Mode and Pro Mode (U5). New visitors start in Simple: one screen,
// three taps, Canary Shield on. Pro is the full terminal. The choice is
// remembered in this browser.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { MODE_KEY, parseMode, type Mode } from "./mode-store";
export type { Mode };

interface Ctx { mode: Mode; ready: boolean; setMode: (m: Mode) => void }
const ModeCtx = createContext<Ctx>({ mode: "simple", ready: false, setMode: () => {} });

export function ModeProvider({ children }: { children: ReactNode }) {
  const [mode, set] = useState<Mode>("simple");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try { set(parseMode(localStorage.getItem(MODE_KEY))); } catch { /* storage blocked: Simple */ }
    setReady(true);
  }, []);
  const setMode = useCallback((m: Mode) => {
    set(m);
    try { localStorage.setItem(MODE_KEY, m); } catch { /* keep it for this visit */ }
  }, []);
  const value = useMemo(() => ({ mode, ready, setMode }), [mode, ready, setMode]);
  return <ModeCtx.Provider value={value}>{children}</ModeCtx.Provider>;
}

export const useMode = () => useContext(ModeCtx);
