"use client";

// Live chain data from the indexer (REST /live plus the /stream WebSocket).
// When NEXT_PUBLIC_INDEXER_URL is unset or the indexer is unreachable, every
// screen falls back to the simulator stream and labels itself "Simulation".

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

export const INDEXER_URL = process.env.NEXT_PUBLIC_INDEXER_URL || "";

const E12 = 1e12;
export const fp = (s: string | null | undefined) => (s ? Number(BigInt(s)) / E12 : 0);

export interface LiveCell { pool: string; thresholdBps: number; horizonSecs: number; priceYes: number; status: number; outcome: number; secsLeft: number; liquidity: string | null; volume: string | null }
export interface LiveMarket {
  key: string; index: number; symbol: string; mark: string; cumFunding: string; oiLong: string; oiShort: string; volume: string;
  feed: { trading: string; reference: string; deviationBps: number; confBps: number; streak: number; demoMode: boolean } | null;
  risk: { key: string; state: number; ema: string; score: string; maxLeverage: string; marginMult: string; oiCap: string; accountCap: string; reduceOnly: boolean; cells: (LiveCell | null)[][] } | null;
}
export interface LiveDoc {
  slot: number; at: number; markets: LiveMarket[];
  exchange: { key: string; insurance: string; feePool: string; totalCollateral: string; adlDeficit: string } | null;
  vaults: { key: string; kind: number; nav: string; senior: string; junior: string; holdings: number }[];
  accounts: { key: string; owner: string; equity: string; maintenance: string; notional: string }[];
}

async function get<T>(path: string): Promise<T> {
  const r = await fetch(`${INDEXER_URL}${path}`, { cache: "no-store" });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

/** The latest /live document, kept fresh by the WebSocket. null in simulation mode. */
export function useChainLive(): { doc: LiveDoc | null; source: "chain" | "simulation" } {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["live"], queryFn: () => get<LiveDoc>("/live"), enabled: !!INDEXER_URL, refetchInterval: 15_000 });
  useEffect(() => {
    if (!INDEXER_URL) return;
    let ws: WebSocket | null = null;
    let stop = false;
    const open = () => {
      ws = new WebSocket(`${INDEXER_URL.replace(/^http/, "ws")}/stream`);
      ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.type === "live") qc.setQueryData(["live"], msg as LiveDoc);
        else if (msg.type === "row") qc.invalidateQueries({ queryKey: ["rows", msg.table] });
      };
      ws.onclose = () => { if (!stop) setTimeout(open, 3_000); };
    };
    open();
    return () => { stop = true; ws?.close(); };
  }, [qc]);
  const doc = q.data && q.data.markets?.length ? q.data : null;
  return { doc, source: doc ? "chain" : "simulation" };
}

/** Rows from an indexer table route, e.g. useRows("/risk/feed", { risk_market }). */
export function useRows<T = Record<string, unknown>>(path: string, params: Record<string, string | undefined> = {}, table?: string) {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined) as [string, string][]).toString();
  return useQuery({ queryKey: ["rows", table ?? path, qs], queryFn: () => get<T[]>(`${path}${qs ? `?${qs}` : ""}`), enabled: !!INDEXER_URL });
}

/** True once mounted: avoids hydration mismatches for time-based values. */
export function useMounted() {
  const [m, setM] = useState(false);
  useEffect(() => setM(true), []);
  return m;
}
