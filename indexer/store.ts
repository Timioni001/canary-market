/**
 * Storage for indexed rows. PgStore writes to Postgres (DATABASE_URL);
 * MemStore keeps bounded tables in memory, for tests and for running the
 * indexer without a database.
 */
import { readFileSync } from "node:fs";
import { KEYS, type Row } from "./ingest.ts";

export interface Query { table: string; where?: Record<string, unknown>; orderBy?: string; desc?: boolean; limit?: number }

export interface Store {
  init(): Promise<void>;
  write(rows: Row[]): Promise<void>;
  query(q: Query): Promise<Record<string, unknown>[]>;
  close(): Promise<void>;
}

const IDENT = /^[a-z_]+$/;
const ident = (s: string) => {
  if (!IDENT.test(s)) throw new Error(`bad identifier ${s}`);
  return s;
};

/** INSERT ... ON CONFLICT for one row, with $n placeholders. */
export function upsertSql(r: Row): { text: string; values: unknown[] } {
  const cols = Object.keys(r.values).map(ident);
  const key = KEYS[r.table] ?? ["sig", "ix"];
  const set = cols.filter((c) => !key.includes(c));
  const text =
    `insert into ${ident(r.table)} (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) ` +
    `on conflict (${key.map(ident).join(", ")}) ` +
    (set.length && KEYS[r.table] ? `do update set ${set.map((c) => `${c} = excluded.${c}`).join(", ")}` : "do nothing");
  const values = cols.map((c) => {
    const v = r.values[c];
    return v !== null && typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v;
  });
  return { text, values };
}

export function selectSql(q: Query): { text: string; values: unknown[] } {
  const where = Object.entries(q.where ?? {});
  const text =
    `select * from ${ident(q.table)}` +
    (where.length ? ` where ${where.map(([k], i) => `${ident(k)} = $${i + 1}`).join(" and ")}` : "") +
    (q.orderBy ? ` order by ${ident(q.orderBy)} ${q.desc === false ? "asc" : "desc"}` : "") +
    ` limit ${Math.min(Math.max(1, q.limit ?? 100), 1_000)}`;
  return { text, values: where.map(([, v]) => v) };
}

export class PgStore implements Store {
  private pool: import("pg").Pool | null = null;
  private url: string;
  constructor(url: string) {
    this.url = url;
  }
  async init() {
    const pg = (await import("pg")).default;
    this.pool = new pg.Pool({ connectionString: this.url, max: 5 });
    await this.pool.query(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  }
  async write(rows: Row[]) {
    const c = await this.pool!.connect();
    try {
      await c.query("begin");
      for (const r of rows) await c.query(upsertSql(r));
      await c.query("commit");
    } catch (e) {
      await c.query("rollback");
      throw e;
    } finally {
      c.release();
    }
  }
  async query(q: Query) {
    return (await this.pool!.query(selectSql(q))).rows;
  }
  async close() {
    await this.pool?.end();
  }
}

export class MemStore implements Store {
  readonly tables = new Map<string, Record<string, unknown>[]>();
  private cap: number;
  constructor(cap = 5_000) {
    this.cap = cap;
  }
  async init() {}
  async write(rows: Row[]) {
    for (const r of rows) {
      const t = this.tables.get(r.table) ?? [];
      const key = KEYS[r.table] ?? ["sig", "ix"];
      const i = t.findIndex((x) => key.every((k) => String(x[k]) === String(r.values[k])));
      if (i >= 0) {
        if (KEYS[r.table]) t[i] = { ...t[i], ...r.values };
      } else {
        t.push({ ...r.values });
        if (t.length > this.cap) t.shift();
      }
      this.tables.set(r.table, t);
    }
  }
  async query(q: Query) {
    let t = [...(this.tables.get(q.table) ?? [])];
    for (const [k, v] of Object.entries(q.where ?? {})) t = t.filter((x) => String(x[k]) === String(v));
    if (q.orderBy) {
      const k = q.orderBy;
      t.sort((a, b) => (Number(a[k]) - Number(b[k])) * (q.desc === false ? 1 : -1));
    }
    return t.slice(0, Math.min(Math.max(1, q.limit ?? 100), 1_000));
  }
  async close() {}
}
