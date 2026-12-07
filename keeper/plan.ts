/**
 * Turns a snapshot of chain state into keeper work. Pure, so the rules are
 * unit-tested without an RPC. The program re-checks every condition, so a
 * wrong guess here costs a failed transaction, never safety.
 */
import type { TaskKind } from "./scheduler.ts";

export interface FeedSnap { key: string; lastSlot: number }
export interface RiskSnap { key: string; feed: string; lastSlot: number }
export interface MarketSnap { key: string; index: number; fundingLastTs: number; queueCount: number }
export interface AccountSnap { key: string; equity: bigint; maintenance: bigint }
export interface PoolSnap { key: string; status: number; windowEnd: number; freezeSecs: number; finalized: boolean }

/** A protection vault: protect when its risk market is at or above `stateMin`. */
export interface VaultSnap { key: string; risk: string; stateMin: number; lastProtectTs: number; budgetLeft: bigint }

export interface Snapshot {
  slot: number;
  now: number;
  feeds: FeedSnap[];
  risks: RiskSnap[];
  markets: MarketSnap[];
  accounts: AccountSnap[];
  pools: PoolSnap[];
  /** Risk state per risk market (0 Normal .. 3 Halted). */
  riskState?: Record<string, number>;
  vaults?: VaultSnap[];
  /** Exchange ledger: Desert Mode flag and the deficit the vault backstop covers. */
  exchange?: { desert: boolean; insurance: bigint; adlDeficit: bigint };
  /** Senior/junior vaults that can backstop the exchange (kind 0, money idle). */
  backstopVaults?: string[];
  /** Unix time of the last solvency root this keeper can see on chain (0 for none). */
  solvencyTs?: number;
}

export interface Planned {
  kind: TaskKind;
  key: string;
  target: string;
  /** Extra action detail: "freeze" or "settle" for pools. */
  action?: string;
}

/** Intervals match keeper_registry::logic::TaskKind::min_interval_slots. */
export const INTERVALS = { oracleSlots: 2, riskSlots: 10, fundingSecs: 60, protectSecs: 60, solvencySecs: 600 };

export function plan(s: Snapshot, iv = INTERVALS): Planned[] {
  const out: Planned[] = [];
  // Desert Mode: the exchange is frozen and users exit on their own. Only
  // the event crank (so queued fills settle) and canary settlement still run.
  const desert = s.exchange?.desert ?? false;
  for (const a of s.accounts) {
    if (!desert && a.maintenance > 0n && a.equity < a.maintenance) out.push({ kind: "liquidate", key: `liquidate:${a.key}`, target: a.key });
  }
  for (const f of desert ? [] : s.feeds) {
    if (s.slot - f.lastSlot >= iv.oracleSlots) out.push({ kind: "oracle", key: `oracle:${f.key}`, target: f.key });
  }
  for (const r of desert ? [] : s.risks) {
    if (s.slot - r.lastSlot >= iv.riskSlots) out.push({ kind: "risk", key: `risk:${r.key}`, target: r.key });
  }
  for (const m of s.markets) {
    if (m.queueCount > 0) out.push({ kind: "events", key: `events:${m.key}`, target: m.key });
    if (!desert && s.now - m.fundingLastTs >= iv.fundingSecs) out.push({ kind: "funding", key: `funding:${m.key}`, target: m.key });
  }
  for (const p of s.pools) {
    if (p.status === 0 && s.now >= p.windowEnd - p.freezeSecs) out.push({ kind: "settle", key: `freeze:${p.key}`, target: p.key, action: "freeze" });
    else if (p.status !== 2 && s.now >= p.windowEnd && p.finalized) out.push({ kind: "settle", key: `settle:${p.key}`, target: p.key, action: "settle" });
  }
  // Waterfall after insurance: junior, then senior, then (on chain, after a
  // wait) ADL. Only when insurance is empty and a deficit is open.
  if (s.exchange && s.exchange.insurance === 0n && s.exchange.adlDeficit > 0n) {
    for (const v of s.backstopVaults ?? []) out.push({ kind: "backstop", key: `backstop:${v}`, target: v });
  }
  if (s.solvencyTs !== undefined && s.now - s.solvencyTs >= iv.solvencySecs) {
    out.push({ kind: "solvency", key: "solvency", target: "solvency" });
  }
  for (const v of desert ? [] : s.vaults ?? []) {
    const state = s.riskState?.[v.risk] ?? 0;
    if (state >= v.stateMin && v.budgetLeft > 0n && s.now - v.lastProtectTs >= iv.protectSecs) {
      out.push({ kind: "protect", key: `protect:${v.key}`, target: v.key });
    }
  }
  return out;
}

/** Accounts closest to liquidation first, for the UI and for alerting. */
export function atRisk(accounts: AccountSnap[], ratio = 1.25): AccountSnap[] {
  return accounts
    .filter((a) => a.maintenance > 0n && a.equity * 100n < a.maintenance * BigInt(Math.round(ratio * 100)))
    .sort((a, b) => Number((a.equity * 10_000n) / a.maintenance - (b.equity * 10_000n) / b.maintenance));
}
