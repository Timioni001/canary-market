"use client";

// The paper account. Until the programs are live on devnet (and for anyone who
// wants to try the product without a wallet), trades, canary buys and
// protection are recorded here, in the browser, against test USDC. Nothing in
// this file touches the chain.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

export interface PaperPosition { id: string; market: string; side: "long" | "short"; size: number; entry: number; lev: number; margin: number; openedAt: number }
export interface PaperCanary { id: string; market: string; question: string; side: "yes" | "no"; shares: number; cost: number; boughtAt: number }
export interface PaperProtection { id: string; market: string; cost: number; maxPayout: number; cover: number; window: string; boughtAt: number }
export interface HistoryItem { id: string; t: number; kind: "funds" | "open" | "close" | "canary" | "protect"; text: string; amount: number }

export interface Account {
  usdc: number;
  funded: boolean;
  positions: PaperPosition[];
  canaries: PaperCanary[];
  protections: PaperProtection[];
  history: HistoryItem[];
  realized: number;
}

const EMPTY: Account = { usdc: 0, funded: false, positions: [], canaries: [], protections: [], history: [], realized: 0 };
// v2: prices became live Pyth prices, so v1 entries were at simulated levels.
const KEY = "canary.paper.v2";
/** Test USDC credited by "Get test funds". Matches the devnet faucet drip. */
export const FAUCET_USDC = 10_000;

export type Result = { ok: true } | { ok: false; reason: string };

interface Ctx {
  account: Account;
  ready: boolean;
  fund: () => void;
  open: (p: Omit<PaperPosition, "id" | "openedAt" | "margin">) => Result;
  close: (id: string, mark: number) => number;
  buyCanary: (c: Omit<PaperCanary, "id" | "boughtAt">) => Result;
  protect: (p: Omit<PaperProtection, "id" | "boughtAt">) => Result;
  reset: () => void;
}

const AccountCtx = createContext<Ctx | null>(null);
const uid = () => Math.random().toString(36).slice(2, 10);
export const usd = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const short = (need: number, have: number): Result => ({ ok: false, reason: `This needs ${usd(need)} and the account holds ${usd(have)}. Get test funds first.` });

export function AccountProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<Account>(EMPTY);
  const [ready, setReady] = useState(false);
  // Actions check balances against the latest state synchronously, so a
  // caller learns at once whether its order went through.
  const ref = useRef(account);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const a = { ...EMPTY, ...JSON.parse(raw) } as Account;
        ref.current = a;
        setAccount(a);
      }
    } catch { /* a corrupt entry starts a fresh account */ }
    setReady(true);
  }, []);

  const commit = useCallback((next: Account) => {
    ref.current = next;
    setAccount(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage full or blocked: keep it in memory */ }
  }, []);

  const log = (a: Account, kind: HistoryItem["kind"], text: string, amount: number): HistoryItem[] =>
    [{ id: uid(), t: Date.now(), kind, text, amount }, ...a.history].slice(0, 200);

  const fund = useCallback(() => {
    const a = ref.current;
    commit({ ...a, funded: true, usdc: a.usdc + FAUCET_USDC, history: log(a, "funds", `Received ${usd(FAUCET_USDC)} test USDC`, FAUCET_USDC) });
  }, [commit]);

  const open = useCallback((p: Omit<PaperPosition, "id" | "openedAt" | "margin">): Result => {
    const a = ref.current;
    const margin = p.size / p.lev;
    if (margin > a.usdc + 1e-9) return short(margin, a.usdc);
    const made: PaperPosition = { ...p, id: uid(), openedAt: Date.now(), margin };
    commit({ ...a, usdc: a.usdc - margin, positions: [made, ...a.positions], history: log(a, "open", `Opened ${usd(p.size)} ${p.market} ${p.side} at ${p.lev.toFixed(1)}x`, -margin) });
    return { ok: true };
  }, [commit]);

  const close = useCallback((id: string, mark: number): number => {
    const a = ref.current;
    const p = a.positions.find((x) => x.id === id);
    if (!p) return 0;
    const pnl = (p.side === "long" ? 1 : -1) * p.size * (mark / p.entry - 1);
    const back = Math.max(0, p.margin + pnl);
    commit({
      ...a,
      usdc: a.usdc + back,
      realized: a.realized + pnl,
      positions: a.positions.filter((x) => x.id !== id),
      history: log(a, "close", `Closed ${p.market} ${p.side} for ${pnl >= 0 ? "+" : "-"}${usd(Math.abs(pnl))}`, back),
    });
    return pnl;
  }, [commit]);

  const buyCanary = useCallback((c: Omit<PaperCanary, "id" | "boughtAt">): Result => {
    const a = ref.current;
    if (c.cost > a.usdc + 1e-9) return short(c.cost, a.usdc);
    commit({ ...a, usdc: a.usdc - c.cost, canaries: [{ ...c, id: uid(), boughtAt: Date.now() }, ...a.canaries], history: log(a, "canary", `Bought ${c.shares.toFixed(0)} ${c.side.toUpperCase()}: ${c.question}`, -c.cost) });
    return { ok: true };
  }, [commit]);

  const protect = useCallback((p: Omit<PaperProtection, "id" | "boughtAt">): Result => {
    const a = ref.current;
    if (p.cost > a.usdc + 1e-9) return short(p.cost, a.usdc);
    commit({ ...a, usdc: a.usdc - p.cost, protections: [{ ...p, id: uid(), boughtAt: Date.now() }, ...a.protections], history: log(a, "protect", `Protected ${p.market}: pays up to ${usd(p.maxPayout)} if the feed breaks within ${p.window}`, -p.cost) });
    return { ok: true };
  }, [commit]);

  const reset = useCallback(() => commit(EMPTY), [commit]);

  const value = useMemo(() => ({ account, ready, fund, open, close, buyCanary, protect, reset }), [account, ready, fund, open, close, buyCanary, protect, reset]);
  return <AccountCtx.Provider value={value}>{children}</AccountCtx.Provider>;
}

export function useAccount() {
  const c = useContext(AccountCtx);
  if (!c) throw new Error("useAccount outside AccountProvider");
  return c;
}

/** Steps of the guided first trade, derived from the account. */
export function useOnboarding() {
  const { account, ready } = useAccount();
  const steps = [
    { id: "funds", label: "Get test funds", href: "/app/portfolio", done: account.funded },
    { id: "trade", label: "Open a position", href: "/app/trade", done: account.history.some((h) => h.kind === "open") },
    { id: "protect", label: "Protect it in one tap", href: "/app/protect", done: account.protections.length > 0 },
  ];
  return { ready, steps, done: steps.every((s) => s.done), next: steps.find((s) => !s.done) };
}
