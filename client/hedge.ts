/**
 * Float port of canary_math::hedge for sizing one-tap hedges off-chain
 * (same algorithm as app/lib/math.ts). The protection program re-derives
 * the requirement on-chain and rejects any under-covering plan.
 */
export interface Scenario { driftBps: number; loss: number }
export interface Offer { thresholdBps: number; price: number }
export interface HedgePlan {
  thresholds: number[];
  shares: number[];
  required: number[];
  cost: number;
  expectedLoss: number;
  worstLoss: number;
}

export function lossAt(s: Scenario[], d: number): number {
  if (!s.length) return 0;
  if (d <= s[0].driftBps) return s[0].driftBps === 0 ? s[0].loss : (s[0].loss * d) / s[0].driftBps;
  for (let k = 1; k < s.length; k++) {
    if (d <= s[k].driftBps) {
      const t = (d - s[k - 1].driftBps) / Math.max(1, s[k].driftBps - s[k - 1].driftBps);
      return s[k - 1].loss + (s[k].loss - s[k - 1].loss) * t;
    }
  }
  return s[s.length - 1].loss;
}

/** Same greedy LP solution as canary_math::hedge::optimize. */
export function optimizeHedge(s: Scenario[], offers: Offer[], alpha: number, worst: number): HedgePlan {
  const n = offers.length;
  const shares = new Array(n).fill(0);
  const required = new Array(n).fill(0);
  let prev = 0, cheapest = 0;
  for (let k = 0; k < n; k++) {
    const next = k + 1 < n ? offers[k + 1].thresholdBps : Math.max(worst, offers[k].thresholdBps);
    const req = Math.max(prev, alpha * lossAt(s, next));
    required[k] = req;
    if (offers[k].price < offers[cheapest].price) cheapest = k;
    shares[cheapest] += req - prev;
    prev = req;
  }
  const cost = shares.reduce((a, sh, k) => a + sh * offers[k].price, 0);
  let el = 0, pPrev = 1;
  const pc = offers.map((o) => (pPrev = Math.min(o.price, pPrev)));
  for (let k = 0; k < n; k++) {
    const mass = Math.max(0, pc[k] - (k + 1 < n ? pc[k + 1] : 0));
    const next = k + 1 < n ? offers[k + 1].thresholdBps : Math.max(worst, offers[k].thresholdBps);
    el += mass * lossAt(s, next);
  }
  return { thresholds: offers.map((o) => o.thresholdBps), shares, required, cost, expectedLoss: el, worstLoss: lossAt(s, worst) };
}

/** Loss curve for a leveraged perp position (same as perp_loss_curve). */
export function perpLossCurve(notional: number, equity: number, mmWeight: number, liqFee: number, drifts: number[]): Scenario[] {
  return drifts.map((d) => {
    const move = (notional * d) / 10_000;
    const liq = equity - move < notional * mmWeight ? notional * liqFee : 0;
    return { driftBps: d, loss: Math.min(equity, move + liq) };
  });
}

