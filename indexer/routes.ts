/** REST routes over the store: path to table, allowed filters and order. Pure. */
import type { Query } from "./store.ts";

export const ROUTES: Record<string, { table: string; filters: string[]; orderBy: string }> = {
  "/fills": { table: "fills", filters: ["market", "maker", "taker"], orderBy: "slot" },
  "/orders": { table: "orders", filters: ["market", "account"], orderBy: "slot" },
  "/funding": { table: "funding", filters: ["market"], orderBy: "slot" },
  "/liquidations": { table: "liquidations", filters: ["market", "account", "kind"], orderBy: "slot" },
  "/positions": { table: "positions", filters: ["account", "market"], orderBy: "slot" },
  "/canary/pools": { table: "canary_pools", filters: ["feed", "status"], orderBy: "slot" },
  "/canary/trades": { table: "canary_trades", filters: ["pool", "kind"], orderBy: "slot" },
  "/risk/surface": { table: "risk_surface_snapshots", filters: ["risk_market"], orderBy: "slot" },
  "/risk/feed": { table: "limit_changes", filters: ["risk_market", "field"], orderBy: "slot" },
  "/feed": { table: "feed_updates", filters: ["market_id"], orderBy: "slot" },
  "/events": { table: "events", filters: ["name", "program"], orderBy: "slot" },
  "/receipts": { table: "liquidation_receipts", filters: ["owner", "account", "market", "sig"], orderBy: "slot" },
  "/solvency/roots": { table: "solvency_roots", filters: [], orderBy: "slot" },
  "/clearing": { table: "clearing_events", filters: ["name", "subject"], orderBy: "slot" },
};

/** Build a store query from a request URL, or null for unknown paths. */
export function toQuery(url: URL): Query | null {
  const r = ROUTES[url.pathname];
  if (!r) return null;
  const where: Record<string, unknown> = {};
  for (const f of r.filters) {
    const v = url.searchParams.get(f);
    if (v !== null) where[f] = v;
  }
  const limit = Number(url.searchParams.get("limit") ?? 100);
  return { table: r.table, where, orderBy: r.orderBy, limit: Number.isFinite(limit) ? limit : 100 };
}
