/**
 * Indexer API: REST over the store, a WebSocket stream of new rows and live
 * state, and a webhook endpoint for Helius raw transaction webhooks.
 *
 * REST (all GET, JSON, newest first, ?limit= up to 1000):
 *   /health                         liveness and ingest lag
 *   /live                           latest on-chain state (markets, risk, vaults, exchange)
 *   /fills?market=                  /orders?market=      /funding?market=
 *   /liquidations?market=           /positions?account=
 *   /canary/pools                   /canary/trades?pool=
 *   /risk/surface?risk_market=      risk score and surface snapshots
 *   /risk/feed?risk_market=         limit and state changes (the Risk Feed screen)
 *   /feed?market_id=                trading vs reference observations
 *   /events?name=                   every decoded event
 *   /receipts?owner=&account=&sig=  liquidation receipts (U3)
 *   /solvency/roots                 posted proof of solvency roots (U4)
 *   /clearing?name=&subject=        Desert Mode, waterfall, bond and governance events
 * WebSocket: ws://host/stream       {type:"row", table, values} and {type:"live", ...}
 * POST /webhook                     Helius raw webhook (Authorization: WEBHOOK_SECRET)
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import type { Query, Store } from "./store.ts";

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

export interface ApiDeps {
  store: Store;
  live: () => unknown;
  health: () => Record<string, unknown>;
  /** Raw Helius webhook payload. */
  onWebhook?: (body: unknown) => Promise<number>;
  webhookSecret?: string;
}

const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));

async function body(req: IncomingMessage, max = 5_000_000): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new Error("payload too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function startApi(port: number, d: ApiDeps): { server: Server; broadcast: (msg: unknown) => void } {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("content-type", "application/json");
    try {
      if (req.method === "OPTIONS") {
        res.setHeader("access-control-allow-headers", "content-type, authorization");
        res.writeHead(204).end();
        return;
      }
      if (req.method === "POST" && url.pathname === "/webhook") {
        if (!d.onWebhook || (d.webhookSecret && req.headers.authorization !== d.webhookSecret)) {
          res.writeHead(401).end(json({ error: "unauthorized" }));
          return;
        }
        const n = await d.onWebhook(JSON.parse(await body(req)));
        res.writeHead(200).end(json({ ingested: n }));
        return;
      }
      if (req.method !== "GET") {
        res.writeHead(405).end(json({ error: "method not allowed" }));
        return;
      }
      if (url.pathname === "/health") {
        res.writeHead(200).end(json(d.health()));
        return;
      }
      if (url.pathname === "/live") {
        res.writeHead(200).end(json(d.live()));
        return;
      }
      const q = toQuery(url);
      if (!q) {
        res.writeHead(404).end(json({ error: "not found", routes: ["/health", "/live", ...Object.keys(ROUTES)] }));
        return;
      }
      res.writeHead(200).end(json(await d.store.query(q)));
    } catch (e) {
      res.writeHead(500).end(json({ error: String(e) }));
    }
  });

  const wss = new WebSocketServer({ server, path: "/stream" });
  const clients = new Set<WebSocket>();
  wss.on("connection", (ws) => {
    clients.add(ws);
    ws.send(json({ type: "live", ...(d.live() as object) }));
    ws.on("close", () => clients.delete(ws));
  });
  const broadcast = (msg: unknown) => {
    const s = json(msg);
    for (const c of clients) if (c.readyState === c.OPEN) c.send(s);
  };
  server.listen(port);
  return { server, broadcast };
}
