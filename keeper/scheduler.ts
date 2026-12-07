/**
 * Keeper task scheduler.
 *
 * - Priority: liquidations first, then risk and oracle updates, then the
 *   event crank, funding, settlement and arbitrage.
 * - Concurrency limit per task kind, so a burst of liquidations cannot starve
 *   risk updates and vice versa.
 * - Dedupe by key: a target already queued or running is not queued twice.
 * - Retry with exponential backoff and jitter, up to a max number of attempts.
 * - Metrics per kind for /health and /metrics.
 */

export type TaskKind = "liquidate" | "risk" | "oracle" | "events" | "funding" | "settle" | "arb" | "protect" | "backstop" | "solvency";

export const PRIORITY: Record<TaskKind, number> = {
  liquidate: 0,
  risk: 1,
  oracle: 1,
  events: 2,
  protect: 3,
  funding: 4,
  settle: 5,
  arb: 6,
  backstop: 0,
  solvency: 6,
};

export const DEFAULT_CONCURRENCY: Record<TaskKind, number> = {
  liquidate: 4,
  risk: 2,
  oracle: 2,
  events: 1,
  protect: 1,
  funding: 1,
  settle: 2,
  arb: 1,
  backstop: 1,
  solvency: 1,
};

export interface Task {
  kind: TaskKind;
  /** Dedupe key, e.g. "liquidate:<account>". */
  key: string;
  run: () => Promise<unknown>;
}

interface Queued extends Task {
  attempts: number;
  readyAt: number;
  seq: number;
}

export interface KindMetrics {
  ok: number;
  failed: number;
  retries: number;
  running: number;
  queued: number;
  totalMs: number;
  lastOkAt: number | null;
  lastError: string | null;
}

export interface SchedulerOptions {
  concurrency?: Partial<Record<TaskKind, number>>;
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
  random?: () => number;
}

export class Scheduler {
  private queue: Queued[] = [];
  private running = new Set<string>();
  private seq = 0;
  private readonly conc: Record<TaskKind, number>;
  private readonly maxAttempts: number;
  private readonly base: number;
  private readonly cap: number;
  private readonly now: () => number;
  private readonly random: () => number;
  readonly metrics = new Map<TaskKind, KindMetrics>();

  constructor(o: SchedulerOptions = {}) {
    this.conc = { ...DEFAULT_CONCURRENCY, ...o.concurrency };
    this.maxAttempts = o.maxAttempts ?? 5;
    this.base = o.baseBackoffMs ?? 500;
    this.cap = o.maxBackoffMs ?? 30_000;
    this.now = o.now ?? Date.now;
    this.random = o.random ?? Math.random;
    for (const k of Object.keys(PRIORITY) as TaskKind[]) {
      this.metrics.set(k, { ok: 0, failed: 0, retries: 0, running: 0, queued: 0, totalMs: 0, lastOkAt: null, lastError: null });
    }
  }

  /** Queue a task unless the same key is already queued or running. */
  push(t: Task): boolean {
    if (this.running.has(t.key) || this.queue.some((q) => q.key === t.key)) return false;
    this.queue.push({ ...t, attempts: 0, readyAt: this.now(), seq: this.seq++ });
    this.m(t.kind).queued++;
    return true;
  }

  backoff(attempt: number): number {
    const exp = Math.min(this.cap, this.base * 2 ** (attempt - 1));
    return Math.round(exp * (0.5 + this.random() * 0.5));
  }

  /** Next runnable task: highest priority, then oldest, respecting limits. */
  private pick(): Queued | undefined {
    const now = this.now();
    let best: Queued | undefined;
    for (const q of this.queue) {
      if (q.readyAt > now || this.m(q.kind).running >= this.conc[q.kind]) continue;
      if (!best || PRIORITY[q.kind] < PRIORITY[best.kind] || (PRIORITY[q.kind] === PRIORITY[best.kind] && q.seq < best.seq)) best = q;
    }
    if (best) this.queue.splice(this.queue.indexOf(best), 1);
    return best;
  }

  /** Start every task that can run now. Returns their promises. */
  tick(): Promise<void>[] {
    const started: Promise<void>[] = [];
    for (let t = this.pick(); t; t = this.pick()) started.push(this.exec(t));
    return started;
  }

  private async exec(t: Queued): Promise<void> {
    const m = this.m(t.kind);
    m.queued--;
    m.running++;
    this.running.add(t.key);
    const start = this.now();
    try {
      await t.run();
      m.ok++;
      m.lastOkAt = this.now();
    } catch (e) {
      t.attempts++;
      m.lastError = e instanceof Error ? e.message : String(e);
      if (t.attempts < this.maxAttempts && !isPermanent(e)) {
        m.retries++;
        m.queued++;
        this.queue.push({ ...t, readyAt: this.now() + this.backoff(t.attempts), seq: this.seq++ });
      } else {
        m.failed++;
      }
    } finally {
      m.totalMs += this.now() - start;
      m.running--;
      this.running.delete(t.key);
    }
  }

  get depth(): number {
    return this.queue.length;
  }

  private m(k: TaskKind): KindMetrics {
    return this.metrics.get(k)!;
  }

  /** Prometheus text exposition. */
  prometheus(): string {
    const lines: string[] = [];
    for (const [k, m] of this.metrics) {
      lines.push(`canary_keeper_tasks_ok{kind="${k}"} ${m.ok}`);
      lines.push(`canary_keeper_tasks_failed{kind="${k}"} ${m.failed}`);
      lines.push(`canary_keeper_tasks_retries{kind="${k}"} ${m.retries}`);
      lines.push(`canary_keeper_tasks_queued{kind="${k}"} ${m.queued}`);
      lines.push(`canary_keeper_tasks_running{kind="${k}"} ${m.running}`);
    }
    lines.push(`canary_keeper_queue_depth ${this.depth}`);
    return lines.join("\n") + "\n";
  }
}

/**
 * Errors that will not succeed on retry: the program rejected the action
 * as not applicable (healthy account, nothing to do, already settled).
 */
export function isPermanent(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /AlreadySettled|NothingToLiquidate|NoWork|NotYetFrozen|WindowOpen|NoViolation|RiskTooLow|BudgetExhausted/.test(msg);
}
