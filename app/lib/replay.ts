// Types for the Replay Lab JSON written by `cargo run -p canary-sim`.

export interface Sample {
  t: number;
  reference: number;
  trading: number;
  deviation_bps: number;
  score: number;
  ema: number;
  state: 0 | 1 | 2 | 3;
  max_leverage: number;
  margin_mult: number;
  oi_cap: number;
  reduce_only: boolean;
  vault_equity: number;
  insurance: number;
  bad_debt: number;
  liquidations: number;
  false_liquidations: number;
  open_interest: number;
  surface: number[];
  depth: number[];
}

export interface SimEvent { t: number; kind: string; text: string }

export interface Summary {
  bad_debt: number;
  insurance_used: number;
  uncovered_bad_debt: number;
  liquidations: number;
  liquidation_events: number;
  false_liquidations: number;
  false_liquidated_notional: number;
  false_liquidation_losses: number;
  vault_drawdown: number;
  vault_pnl: number;
  attacker_profit: number;
  canary_payout_vault: number;
  canary_payout_insurance: number;
  canary_payout_trader_a: number;
  trader_a_pnl: number;
  protection_spent: number;
  peak_state: string;
  min_max_leverage: number;
  undercollateralized_steps: number;
}

export interface Run { canary_on: boolean; summary: Summary; samples: Sample[]; events: SimEvent[] }

export interface Replay {
  id: string;
  title: string;
  summary: string;
  incident_start: number;
  on: Run;
  off: Run;
}

export const THRESHOLDS = [200, 500, 1000];
export const HORIZONS = [900, 3600, 14400];
export const STATES = ["Normal", "Elevated", "Critical", "Halted"] as const;

export const horizonLabel = (h: number) => (h >= 3600 ? `${h / 3600}h` : `${h / 60}m`);
export const thresholdLabel = (b: number) => `${b / 100}%`;

const cache = new Map<string, Promise<Replay>>();

/** Fetches a replay once per page load; callers share the parsed result. */
export function loadReplay(id: string): Promise<Replay> {
  let p = cache.get(id);
  if (!p) {
    p = fetch(`/replays/${id}.json`).then((r) => {
      if (!r.ok) throw new Error(`replay ${id}: ${r.status}`);
      return r.json() as Promise<Replay>;
    });
    p.catch(() => cache.delete(id));
    cache.set(id, p);
  }
  return p;
}
