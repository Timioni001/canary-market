/**
 * The indexer's Store on Durable Object SQLite. Same schema as Postgres
 * (indexer/schema.sql), adapted: numeric and jsonb columns are stored as text
 * so 128-bit integers keep every digit, booleans as 0 or 1, times as ISO text.
 */
import { KEYS, type Row } from "../../../indexer/ingest.ts";
import type { Query, Store } from "../../../indexer/store.ts";
import { selectSql, upsertSql } from "../../../indexer/store.ts";

type Sql = { exec: (q: string, ...b: unknown[]) => { toArray(): Record<string, unknown>[] } };

/** Postgres DDL to SQLite DDL, plus the boolean and JSON columns to restore on read. */
export function sqliteSchema(pg: string): { ddl: string; booleans: Set<string>; json: Set<string> } {
  const booleans = new Set<string>(), json = new Set<string>();
  for (const m of pg.matchAll(/(\w+) boolean/g)) booleans.add(m[1]);
  for (const m of pg.matchAll(/(\w+) jsonb/g)) json.add(m[1]);
  const ddl = pg
    .replace(/--.*$/gm, "")
    .replace(/\bnumeric\b/g, "text")
    .replace(/\bjsonb\b/g, "text")
    .replace(/\btimestamptz\b/g, "text")
    .replace(/\bboolean\b/g, "integer");
  return { ddl, booleans, json };
}

/** $1, $2 placeholders to SQLite's ?1, ?2. */
const qmarks = (text: string) => text.replace(/\$(\d+)/g, "?$1");

export function bind(v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Date) return v.toISOString();
  return v;
}

export class SqlStore implements Store {
  private sql: Sql;
  private schema: ReturnType<typeof sqliteSchema>;
  /** Rows written since the store was created, for the daily write budget. */
  written = 0;
  constructor(sql: Sql, pgSchema: string) {
    this.sql = sql;
    this.schema = sqliteSchema(pgSchema);
  }
  async init() {
    for (const stmt of this.schema.ddl.split(";").map((s) => s.trim()).filter(Boolean)) this.sql.exec(stmt);
  }
  async write(rows: Row[]) {
    for (const r of rows) {
      const { text, values } = upsertSql(r);
      this.sql.exec(qmarks(text), ...values.map(bind));
      this.written++;
    }
  }
  async query(q: Query) {
    const { text, values } = selectSql(q);
    // Text columns: compare and order as stored; slot is an integer.
    return this.sql.exec(qmarks(text), ...values.map(bind)).toArray().map((row) => this.restore(row));
  }
  private restore(row: Record<string, unknown>) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (this.schema.booleans.has(k) && v !== null) out[k] = v === 1;
      else if (this.schema.json.has(k) && typeof v === "string") out[k] = JSON.parse(v);
      else out[k] = v;
    }
    return out;
  }
  /** Keep each event table to its newest `keep` rows so storage stays bounded. */
  prune(keep = 20_000) {
    for (const t of ["events", "orders", "fills", "funding", "canary_trades", "feed_updates", "limit_changes", "risk_surface_snapshots"]) {
      this.sql.exec(`delete from ${t} where rowid in (select rowid from ${t} order by slot desc limit -1 offset ?)`, keep);
    }
  }
  async close() {}
}

export { KEYS };
