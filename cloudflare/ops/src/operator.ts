/**
 * The always-on operator: one Durable Object that runs the keeper, the
 * trading agents and the indexer on a single alarm loop, and serves the
 * indexer's REST and WebSocket API to the app.
 *
 * One object on purpose: the Workers Free plan allows 13,000 GB-s of Durable
 * Object time a day, enough for one object that is always awake.
 *
 * Every phase has its own interval (vars in wrangler.jsonc), so the loop fits
 * a free RPC plan. Nothing here holds a long-lived RPC connection:
 * transactions are confirmed by polling signature status.
 */
import { DurableObject } from "cloudflare:workers";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { connectWith, PROGRAMS, type Programs } from "../../../client/programs.ts";
import { PROGRAM_IDS } from "../../../client/ids.ts";
import { Trader, fpToNum } from "../../../client/trade.ts";
import { Actions, loadWorld, snapshot, type World } from "../../../keeper/chain.ts";
import { plan, type Planned } from "../../../keeper/plan.ts";
import { ensureGrid } from "../../../scripts/lib/grid.ts";
import { act, EVERY, type Agent, type Role } from "../../../keeper/agents/main.ts";
import { parsers, rowsFromLogs, type Parser } from "../../../indexer/logs.ts";
import { liveState } from "../../../indexer/live.ts";
import { toQuery, ROUTES } from "../../../indexer/routes.ts";
import type { Row } from "../../../indexer/ingest.ts";
import { slotViews } from "../../../keeper/chain.ts";
import { verifyRiskIx } from "../../../client/zk.ts";
import { riskOraclePda } from "../../../client/pda.ts";
import { ComputeBudgetProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import schemaSql from "../../../indexer/schema.sql";
import { IDLS } from "./idls.ts";
import { SqlStore } from "./sqlstore.ts";
import { cachedBlockhash, pollingConfirm } from "./rpc.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface Env {
  OPS: DurableObjectNamespace<import("./operator.ts").Operator>;
  RPC_URL: string;
  OPS_SECRET_KEY: string;
  AGENT_KEYS?: string;
  SOLVENCY_PUBLISH_TOKEN?: string;
  SOLVENCY_PUBLISH_URL?: string;
  COLLATERAL_MINT?: string;
  ROLL_GRID?: string;
  TICK_MS?: string;
  WORLD_MS?: string;
  INDEX_MS?: string;
  AGENT_SCALE?: string;
  MAX_TASKS?: string;
  /** Minimum ms between two tasks of a kind on one target, e.g. {"oracle":30000}. */
  TASK_MIN_MS?: string;
  ROLL_MS?: string;
}

const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)), {
    status, headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
  });
const IDS: Record<string, PublicKey> = {
  oracle_aggregator: PROGRAM_IDS.oracleAggregator, canary: PROGRAM_IDS.canary, risk_controller: PROGRAM_IDS.riskController,
  perp_engine: PROGRAM_IDS.perpEngine, protection: PROGRAM_IDS.protection, keeper_registry: PROGRAM_IDS.keeperRegistry,
};

interface Stat { ok: number; err: number; last?: number; lastError?: string; lastSig?: string }

export class Operator extends DurableObject<Env> {
  private store: SqlStore;
  private p?: Programs;
  private actions?: Actions;
  private roller?: Trader;
  private agents: Agent[] = [];
  private ps: Parser[] = [];
  private world?: World;
  private worldAt = 0;
  private rollAt = 0;
  private indexAt = 0;
  private pruneAt = 0;
  private lastLoop = 0;
  private lastIngest = 0;
  private live: any = { slot: 0, markets: [], vaults: [], accounts: [] };
  private marks = new Map<string, number[]>();
  private taskAt = new Map<string, number>();
  /** Last success per task key: not repeated until the world has been reloaded since. */
  private doneAt = new Map<string, number>();
  /** Failed task keys wait before retrying: 30 s, doubling to 10 minutes. */
  private backoff = new Map<string, { until: number; ms: number }>();
  private stats = new Map<string, Stat>();
  private holdUntil = 0;
  private proofAt = 0;
  private lastProof: { sig?: string; score?: number; at?: number; error?: string } = {};
  private surfaceKey = "";
  private started = Date.now();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // keeper/chain.ts reads these for the solvency tree publisher.
    if (env.SOLVENCY_PUBLISH_URL) process.env.SOLVENCY_PUBLISH_URL = env.SOLVENCY_PUBLISH_URL;
    if (env.SOLVENCY_PUBLISH_TOKEN) process.env.SOLVENCY_PUBLISH_TOKEN = env.SOLVENCY_PUBLISH_TOKEN;
    this.store = new SqlStore(ctx.storage.sql as any, schemaSql);
    ctx.blockConcurrencyWhile(async () => {
      await this.store.init();
      this.ctx.storage.sql.exec("create table if not exists kv (k text primary key, v text)");
      const live = this.kv("live");
      if (live) this.live = JSON.parse(live);
    });
  }

  private kv(k: string, v?: string): string | null {
    if (v !== undefined) {
      this.ctx.storage.sql.exec("insert into kv (k, v) values (?, ?) on conflict (k) do update set v = excluded.v", k, v);
      return v;
    }
    const r = this.ctx.storage.sql.exec("select v from kv where k = ?", k).toArray()[0];
    return (r?.v as string) ?? null;
  }

  /** Successful tasks per kind since UTC midnight, kept across restarts. */
  private today(): { day: string; counts: Record<string, number> } {
    const day = new Date().toISOString().slice(0, 10);
    const raw = this.kv("today");
    const t = raw ? (JSON.parse(raw) as { day: string; counts: Record<string, number> }) : null;
    return t && t.day === day ? t : { day, counts: {} };
  }

  private countToday(kind: string) {
    const t = this.today();
    t.counts[kind] = (t.counts[kind] ?? 0) + 1;
    this.kv("today", JSON.stringify(t));
  }

  private stat(name: string, f: (s: Stat) => void) {
    const s = this.stats.get(name) ?? { ok: 0, err: 0 };
    f(s);
    this.stats.set(name, s);
  }

  private log(msg: string, extra: Record<string, unknown> = {}) {
    console.log(JSON.stringify({ msg, ...extra }, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
  }

  /** Build the RPC client, wallets and parsers once per object lifetime. */
  private boot() {
    if (this.p) return;
    if (!this.env.RPC_URL || !this.env.OPS_SECRET_KEY) throw new Error("RPC_URL and OPS_SECRET_KEY secrets are required");
    const ops = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(this.env.OPS_SECRET_KEY)));
    const p = connectWith(IDLS, ops, this.env.RPC_URL);
    (p.connection as any).confirmTransaction = pollingConfirm(p.connection);
    (p.connection as any).getLatestBlockhash = cachedBlockhash(p.connection);
    this.p = p;
    this.actions = new Actions(p, () => this.world!);
    if (this.env.ROLL_GRID === "1" && this.env.COLLATERAL_MINT) this.roller = new Trader(p, ops);
    const keys: Record<string, number[]> = this.env.AGENT_KEYS ? JSON.parse(this.env.AGENT_KEYS) : {};
    const scale = num(this.env.AGENT_SCALE, 1);
    this.agents = Object.entries(keys).map(([name, sk]) => {
      const role = name.replace(/-\d+$/, "") as Role;
      if (!(role in EVERY)) throw new Error(`unknown agent role ${name}`);
      return { role, name, trader: new Trader(p, Keypair.fromSecretKey(Uint8Array.from(sk))), next: Date.now() + Math.random() * EVERY[role] * scale, hedged: new Set<string>() };
    });
    this.ps = parsers(PROGRAMS.map((name) => ({ name, programId: IDS[name], idl: IDLS[name] })));
    this.log("booted", { ops: ops.publicKey.toBase58(), agents: this.agents.map((a) => a.name) });
  }

  /** Start the loop if it is not running. Called by the cron watchdog and by /start. */
  async ensureRunning(): Promise<number | null> {
    const at = await this.ctx.storage.getAlarm();
    if (at === null || at < Date.now() - 60_000) await this.ctx.storage.setAlarm(Date.now() + 1_000);
    return at;
  }

  async alarm() {
    const tick = num(this.env.TICK_MS, 10_000);
    const started = Date.now();
    try {
      this.boot();
      await this.tick();
      this.lastLoop = Date.now();
      this.stat("loop", (s) => { s.ok++; s.last = Date.now(); });
    } catch (e) {
      this.stat("loop", (s) => { s.err++; s.lastError = String(e).slice(0, 300); });
      this.log("loop error", { error: String(e).slice(0, 300) });
    } finally {
      // Catch everything and always reschedule: an uncaught throw would only
      // retry with backoff, and only six times.
      await this.ctx.storage.setAlarm(Math.max(Date.now() + 1_000, started + tick));
    }
  }

  private async tick() {
    const p = this.p!;
    const now = Date.now();
    if (!this.world || now - this.worldAt > num(this.env.WORLD_MS, 30_000)) {
      this.world = await loadWorld(p);
      this.worldAt = now;
      for (const m of this.world.markets) {
        const h = this.marks.get(m.publicKey.toBase58()) ?? [];
        h.push(fpToNum(m.account.mark));
        this.marks.set(m.publicKey.toBase58(), h.slice(-200));
      }
    }
    await this.keeper(now);
    await this.agentsPhase(now);
    await this.indexer(now);
  }

  // ---- keeper

  private async keeper(now: number) {
    const p = this.p!, w = this.world!;
    const snap = await snapshot(p, w);
    const min: Record<string, number> = { oracle: 30_000, risk: 60_000, funding: 60_000, events: 10_000, ...(this.env.TASK_MIN_MS ? JSON.parse(this.env.TASK_MIN_MS) : {}) };
    const due = plan(snap).filter((t) => {
      if (t.kind === "risk" && now < this.holdUntil) return false; // a proof of the current oracle is in flight
      if ((this.backoff.get(`${t.kind}:${t.key}`)?.until ?? 0) > now) return false;
      if ((this.doneAt.get(`${t.kind}:${t.key}`) ?? 0) >= this.worldAt && t.kind !== "oracle" && t.kind !== "risk") return false;
      return now - (this.taskAt.get(`${t.kind}:${t.key}`) ?? 0) >= (min[t.kind] ?? 0);
    });
    for (const t of due.slice(0, num(this.env.MAX_TASKS, 3))) await this.runTask(t, now);

    if (this.roller && now - this.rollAt > num(this.env.ROLL_MS, 60_000)) {
      this.rollAt = now;
      for (const r of w.risks) {
        try {
          const made = await ensureGrid(this.roller, r.publicKey, new PublicKey(this.env.COLLATERAL_MINT!), undefined, (m) => this.log("grid", { detail: m }));
          this.stat("grid", (s) => { s.ok += made; s.last = Date.now(); });
          if (made) this.worldAt = 0;
        } catch (e) {
          this.stat("grid", (s) => { s.err++; s.lastError = String(e).slice(0, 300); });
        }
      }
    }
  }

  private async runTask(t: Planned, now: number) {
    this.taskAt.set(`${t.kind}:${t.key}`, now);
    try {
      const sig = await this.actions!.run(t);
      this.stat(t.kind, (s) => { s.ok++; s.last = Date.now(); s.lastSig = sig; });
      this.countToday(t.kind);
      this.backoff.delete(`${t.kind}:${t.key}`);
      this.doneAt.set(`${t.kind}:${t.key}`, Date.now());
      this.log("task ok", { kind: t.kind, target: t.target, sig });
    } catch (e) {
      const b = this.backoff.get(`${t.kind}:${t.key}`);
      const ms = Math.min(600_000, b ? b.ms * 2 : 30_000);
      this.backoff.set(`${t.kind}:${t.key}`, { until: Date.now() + ms, ms });
      this.stat(t.kind, (s) => { s.err++; s.lastError = String(e).slice(0, 300); });
      this.log("task error", { kind: t.kind, target: t.target, error: String(e).slice(0, 300) });
    }
  }

  // ---- agents

  private async agentsPhase(now: number) {
    const scale = num(this.env.AGENT_SCALE, 1);
    const due = this.agents.filter((a) => a.next <= now).slice(0, 2);
    for (const a of due) {
      a.next = now + EVERY[a.role] * scale * (0.7 + Math.random() * 0.6);
      try {
        await act(a, this.world!, this.marks);
        this.stat(`agent:${a.role}`, (s) => { s.ok++; s.last = Date.now(); });
      } catch (e) {
        this.stat(`agent:${a.role}`, (s) => { s.err++; s.lastError = String(e).slice(0, 300); });
      }
    }
  }

  // ---- indexer

  private async indexer(now: number) {
    const p = this.p!, w = this.world!;
    const slot = await p.connection.getSlot("confirmed");
    const doc = liveState(w, slot);
    this.live = doc;
    this.broadcast({ type: "live", ...doc });

    // Surface snapshot and positions only when they change (row-write budget).
    const rows: Row[] = [];
    for (const m of doc.markets) {
      if (!m.risk) continue;
      const key = `${m.risk.key}:${m.risk.state}:${m.risk.score}:${m.risk.maxLeverage}`;
      if (key !== this.surfaceKey) {
        this.surfaceKey = key;
        rows.push({ table: "risk_surface_snapshots", values: { risk_market: m.risk.key, slot, ts: new Date(), score: m.risk.score, ema: m.risk.ema, state: m.risk.state, max_leverage: m.risk.maxLeverage, cells: m.risk.cells } });
        this.kv("live", JSON.stringify(doc));
      }
    }
    for (const a of w.margins) {
      for (const sv of slotViews(a.account)) {
        rows.push({ table: "positions", values: { account: a.publicKey.toBase58(), market: sv.market, base: sv.base.toString(), quote: sv.quote.toString(), collateral: a.account.collateral.toString(), slot } });
      }
    }
    if (now - this.indexAt > num(this.env.INDEX_MS, 30_000)) {
      this.indexAt = now;
      rows.push(...(await this.pollLogs()));
    }
    if (rows.length) await this.store.write(rows);
    for (const r of rows) if (r.table !== "events" && r.table !== "positions") this.broadcast({ type: "row", table: r.table, values: r.values });
    if (now - this.pruneAt > 3_600_000) {
      this.pruneAt = now;
      this.store.prune();
    }
  }

  /** New transactions of each program since the last cursor, oldest first. */
  private async pollLogs(): Promise<Row[]> {
    const c = this.p!.connection;
    const out: Row[] = [];
    const seen = new Set<string>();
    for (const name of PROGRAMS) {
      const cursor = this.kv(`cursor:${name}`) ?? undefined;
      try {
        const sigs = await c.getSignaturesForAddress(IDS[name], { until: cursor, limit: cursor ? 25 : 10 }, "confirmed");
        if (!sigs.length) continue;
        for (const x of [...sigs].reverse()) {
          if (x.err || seen.has(x.signature)) continue;
          seen.add(x.signature);
          const tx = await c.getTransaction(x.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
          if (tx?.meta?.logMessages) out.push(...rowsFromLogs(this.ps, tx.meta.logMessages, x.signature, tx.slot, tx.blockTime ?? null));
        }
        this.kv(`cursor:${name}`, sigs[0].signature);
      } catch (e) {
        this.stat("index", (s) => { s.err++; s.lastError = String(e).slice(0, 300); });
      }
    }
    this.lastIngest = Date.now();
    this.stat("index", (s) => { s.ok += out.length; s.last = Date.now(); });
    return out;
  }

  private broadcast(msg: unknown) {
    const s = JSON.stringify(msg, (_, x) => (typeof x === "bigint" ? x.toString() : x));
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(s); } catch { /* closed */ }
    }
  }

  // ---- Proof of Risk: proofs made off Workers (GitHub Actions) are sent from here

  private async submitProof(body: { proof: string; score: number }) {
    const p = this.p!;
    if (Date.now() - this.proofAt < 5 * 60_000) return json({ error: "one proof per 5 minutes" }, 429);
    this.proofAt = Date.now();
    const risk = this.world?.risks[0];
    if (!risk) return json({ error: "no risk market" }, 503);
    const proof = Uint8Array.from(atob(body.proof), (ch) => ch.charCodeAt(0));
    if (proof.length !== 388 || !Number.isInteger(body.score) || body.score < 0 || body.score > 10_000) return json({ error: "bad proof or score" }, 400);
    const { blockhash } = await p.connection.getLatestBlockhash("confirmed");
    const msg = new TransactionMessage({
      payerKey: p.provider.wallet.publicKey, recentBlockhash: blockhash,
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), verifyRiskIx(riskOraclePda(risk.publicKey), proof, body.score)],
    }).compileToV0Message();
    const tx = await p.provider.wallet.signTransaction(new VersionedTransaction(msg));
    try {
      // Preflight simulation rejects a bad proof before it costs a fee.
      const sig = await p.connection.sendTransaction(tx);
      const res = await p.connection.confirmTransaction(sig, "confirmed");
      if (res.value.err) throw new Error(JSON.stringify(res.value.err));
      this.lastProof = { sig, score: body.score, at: Date.now() };
      this.stat("proof", (s) => { s.ok++; s.last = Date.now(); s.lastSig = sig; });
      return json({ sig });
    } catch (e) {
      this.lastProof = { error: String(e).slice(0, 300), at: Date.now() };
      this.stat("proof", (s) => { s.err++; s.lastError = String(e).slice(0, 300); });
      return json({ error: String(e).slice(0, 300) }, 422);
    } finally {
      this.holdUntil = 0;
    }
  }

  // ---- HTTP

  health() {
    const stale = !this.lastLoop || Date.now() - this.lastLoop > num(this.env.TICK_MS, 10_000) * 6;
    return {
      ok: !stale,
      lastLoop: this.lastLoop || null,
      lastIngest: this.lastIngest || null,
      lagMs: this.lastIngest ? Date.now() - this.lastIngest : null,
      upSince: this.started,
      wallet: this.p?.provider.wallet.publicKey.toBase58() ?? null,
      agents: this.agents.map((a) => a.name),
      kinds: Object.fromEntries(this.stats),
      today: this.today(),
      proof: this.lastProof,
      rowsWritten: this.store.written,
      store: "durable-object-sqlite",
    };
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    // Watchdog: any request re-arms the loop if its alarm is missing.
    this.ctx.waitUntil(this.ensureRunning());
    if (url.pathname === "/stream") {
      if (req.headers.get("upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ type: "live", ...this.live }));
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === "/start") return json({ alarm: await this.ensureRunning() });
    if (url.pathname === "/health" || url.pathname === "/keeper/health") {
      const h = this.health();
      return json(h, h.ok ? 200 : 503);
    }
    if (url.pathname === "/live") return json(this.live);
    if (req.method === "POST" && url.pathname === "/proof/hold") {
      // Pause risk updates so the oracle a proof is made from stays current.
      if (Date.now() - this.proofAt < 5 * 60_000) return json({ error: "one proof per 5 minutes" }, 429);
      this.holdUntil = Date.now() + 3 * 60_000;
      return json({ holdUntil: this.holdUntil });
    }
    if (req.method === "POST" && url.pathname === "/proof") {
      this.boot();
      return this.submitProof(await req.json());
    }
    const q = toQuery(url);
    if (!q) return json({ error: "not found", routes: ["/health", "/keeper/health", "/live", "/stream", ...Object.keys(ROUTES)] }, 404);
    return json(await this.store.query(q));
  }

  webSocketMessage() { /* clients only listen */ }
  webSocketClose(ws: WebSocket, code: number) {
    try { ws.close(code, "bye"); } catch { /* already closed */ }
  }
}
