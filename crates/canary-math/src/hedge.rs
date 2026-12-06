//! Hedge optimizer and verifier.
//!
//! A user's exposure to feed failure is a loss curve `L(d)`: the loss if the
//! trading feed drifts by `d` against them. A canary at threshold `t_k` pays one
//! unit per share if the drift reaches `t_k`, so canaries are nested: a drift
//! in `[t_k, t_{k+1})` pays every canary with threshold `<= t_k`.
//!
//! To cover share `alpha` of the loss, cumulative shares up to `t_k` must reach
//! `b_k = alpha * L(t_{k+1})` (with `t_{n+1}` = the worst scenario). This is a
//! linear program with nested constraints whose optimum is greedy: each
//! increment `b_k - b_{k-1}` is bought at the cheapest threshold `j <= k`. On an
//! arbitrage-free surface prices fall with threshold, so that is simply
//! threshold `k`; on a broken surface the optimizer exploits the cheaper cell.
//!
//! The solver runs off-chain. On-chain, [`verify`] re-checks every coverage
//! constraint in O(n) and execution enforces a max total cost.

use crate::{Fp, MResult, MathError};

pub const MAX_LEGS: usize = 6;

/// One scenario of the loss curve.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Scenario {
    pub drift_bps: u32,
    pub loss: Fp,
}

/// Canary offered for one threshold at the chosen horizon.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Offer {
    pub threshold_bps: u32,
    /// YES price (probability).
    pub price: Fp,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct HedgePlan {
    pub n: u8,
    pub thresholds_bps: [u32; MAX_LEGS],
    pub shares: [Fp; MAX_LEGS],
    /// Marginal-price cost estimate (execution re-quotes on the AMM).
    pub est_cost: Fp,
    /// Probability-weighted loss over the canary-implied drift distribution.
    pub expected_loss: Fp,
    /// Loss in the worst scenario considered.
    pub worst_loss: Fp,
    /// Required cumulative coverage per threshold.
    pub required: [Fp; MAX_LEGS],
}

/// Loss at `drift_bps` by linear interpolation of a sorted scenario list
/// (flat beyond the ends; zero below the first point if it starts above 0).
pub fn loss_at(scen: &[Scenario], drift_bps: u32) -> MResult<Fp> {
    if scen.is_empty() {
        return Ok(Fp::ZERO);
    }
    if drift_bps <= scen[0].drift_bps {
        if scen[0].drift_bps == 0 {
            return Ok(scen[0].loss);
        }
        let t = Fp::from_ratio(drift_bps as i128, scen[0].drift_bps as i128)?;
        return scen[0].loss.mul_down(t);
    }
    for w in scen.windows(2) {
        if drift_bps <= w[1].drift_bps {
            let span = (w[1].drift_bps - w[0].drift_bps) as i128;
            let t = Fp::from_ratio((drift_bps - w[0].drift_bps) as i128, span.max(1))?;
            return Fp::lerp(w[0].loss, w[1].loss, t);
        }
    }
    Ok(scen[scen.len() - 1].loss)
}

/// Solve for the cheapest staircase covering `alpha` of the loss.
pub fn optimize(scen: &[Scenario], offers: &[Offer], alpha: Fp, worst_drift_bps: u32) -> MResult<HedgePlan> {
    let n = offers.len();
    if n == 0 || n > MAX_LEGS || alpha < Fp::ZERO || alpha > Fp::ONE {
        return Err(MathError::InvalidInput);
    }
    if offers.windows(2).any(|w| w[0].threshold_bps >= w[1].threshold_bps)
        || scen.windows(2).any(|w| w[0].drift_bps >= w[1].drift_bps || w[0].loss > w[1].loss)
    {
        return Err(MathError::InvalidInput);
    }
    let mut plan = HedgePlan { n: n as u8, ..Default::default() };
    let mut prev_req = Fp::ZERO;
    let mut cheapest = 0usize;
    for k in 0..n {
        plan.thresholds_bps[k] = offers[k].threshold_bps;
        let next = if k + 1 < n { offers[k + 1].threshold_bps } else { worst_drift_bps.max(offers[k].threshold_bps) };
        let req = alpha.mul_up(loss_at(scen, next)?)?.max(prev_req);
        plan.required[k] = req;
        if offers[k].price < offers[cheapest].price {
            cheapest = k;
        }
        let inc = req.sub(prev_req)?;
        plan.shares[cheapest] = plan.shares[cheapest].add(inc)?;
        prev_req = req;
    }
    for k in 0..n {
        plan.est_cost = plan.est_cost.add(plan.shares[k].mul_up(offers[k].price)?)?;
    }
    // Expected loss using canary odds as P(drift >= t_k), monotone-clamped.
    let mut el = Fp::ZERO;
    let mut p_prev = Fp::ONE;
    let mut p_cum = [Fp::ZERO; MAX_LEGS];
    for k in 0..n {
        p_cum[k] = offers[k].price.min(p_prev);
        p_prev = p_cum[k];
    }
    for k in 0..n {
        let p_next = if k + 1 < n { p_cum[k + 1] } else { Fp::ZERO };
        let mass = p_cum[k].sub(p_next)?.max(Fp::ZERO);
        let next = if k + 1 < n { offers[k + 1].threshold_bps } else { worst_drift_bps.max(offers[k].threshold_bps) };
        el = el.add(mass.mul_down(loss_at(scen, next)?)?)?;
    }
    plan.expected_loss = el;
    plan.worst_loss = loss_at(scen, worst_drift_bps)?;
    Ok(plan)
}

/// On-chain check: every coverage constraint holds within `tolerance`.
pub fn verify(plan: &HedgePlan, tolerance: Fp) -> MResult<()> {
    let n = plan.n as usize;
    if n == 0 || n > MAX_LEGS {
        return Err(MathError::InvalidInput);
    }
    let mut cum = Fp::ZERO;
    for k in 0..n {
        if plan.shares[k].is_neg() {
            return Err(MathError::InvalidInput);
        }
        if k > 0 && plan.thresholds_bps[k] <= plan.thresholds_bps[k - 1] {
            return Err(MathError::InvalidInput);
        }
        cum = cum.add(plan.shares[k])?;
        if cum.add(tolerance)? < plan.required[k] {
            return Err(MathError::InvalidInput);
        }
    }
    Ok(())
}

/// Loss curve of a single leveraged perp position under adverse feed drift:
/// mark-to-market loss `notional * d`, plus the liquidation fee once the
/// position crosses maintenance, capped at the account's equity (a position
/// cannot lose more than its margin unless the feed gaps through it, which is
/// the insurance fund's problem, not the trader's).
pub fn perp_loss_curve(notional: Fp, equity: Fp, mm_weight: Fp, liq_fee: Fp, drifts_bps: &[u32]) -> MResult<[Scenario; MAX_LEGS + 2]> {
    if drifts_bps.len() > MAX_LEGS + 2 {
        return Err(MathError::InvalidInput);
    }
    let mut out = [Scenario::default(); MAX_LEGS + 2];
    for (k, &d) in drifts_bps.iter().enumerate() {
        let move_loss = notional.mul_up(Fp::from_bps(d as i64))?;
        let remaining = equity.sub(move_loss)?;
        let mm = notional.mul_up(mm_weight)?;
        let liq = if remaining < mm { notional.mul_up(liq_fee)? } else { Fp::ZERO };
        out[k] = Scenario { drift_bps: d, loss: move_loss.add(liq)?.min(equity) };
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offers() -> [Offer; 3] {
        [
            Offer { threshold_bps: 200, price: Fp::from_f64(0.20) },
            Offer { threshold_bps: 500, price: Fp::from_f64(0.08) },
            Offer { threshold_bps: 1_000, price: Fp::from_f64(0.02) },
        ]
    }

    fn scen() -> Vec<Scenario> {
        // $10k notional at 10x on $1k equity.
        let s = perp_loss_curve(Fp::from_int(10_000), Fp::from_int(1_000), Fp::from_f64(0.03), Fp::from_bps(100), &[0, 200, 500, 750, 1_000, 2_000]).unwrap();
        s[..6].to_vec()
    }

    #[test]
    fn loss_curve_caps_at_equity() {
        let s = scen();
        assert_eq!(s[1].loss, Fp::from_int(200));
        assert_eq!(s[2].loss, Fp::from_int(500));
        assert_eq!(s[3].loss, Fp::from_int(850), "750 + 100 liquidation fee");
        assert_eq!(s[4].loss, Fp::from_int(1_000), "capped at equity");
    }

    #[test]
    fn staircase_is_feasible_and_cheapest_monotone() {
        let s = scen();
        let plan = optimize(&s, &offers(), Fp::from_f64(0.8), 2_000).unwrap();
        verify(&plan, Fp::ZERO).unwrap();
        // b = 0.8 * [L(5%), L(10%), L(20%)] = [400, 800, 800]
        assert_eq!(plan.shares[0], Fp::from_int(400));
        assert_eq!(plan.shares[1], Fp::from_int(400));
        assert_eq!(plan.shares[2], Fp::ZERO);
        assert_eq!(plan.est_cost, Fp::from_int(112));
        assert_eq!(plan.worst_loss, Fp::from_int(1_000));
    }

    #[test]
    fn exploits_broken_surface() {
        let s = scen();
        let mut o = offers();
        o[1].price = Fp::from_f64(0.25); // 5% priced above 2%: buy at 2% instead
        let plan = optimize(&s, &o, Fp::from_f64(0.8), 2_000).unwrap();
        verify(&plan, Fp::ZERO).unwrap();
        assert_eq!(plan.shares[1], Fp::ZERO);
        assert_eq!(plan.shares[0], Fp::from_int(800));
    }

    #[test]
    fn verify_rejects_undercoverage() {
        let s = scen();
        let mut plan = optimize(&s, &offers(), Fp::from_f64(0.8), 2_000).unwrap();
        plan.shares[0] = Fp::from_int(100);
        assert!(verify(&plan, Fp::ONE).is_err());
    }

    #[test]
    fn expected_loss_uses_canary_odds() {
        let plan = optimize(&scen(), &offers(), Fp::ONE, 2_000).unwrap();
        // P in [2,5) = 0.12 -> L(5%)=500; [5,10) = 0.06 -> 1000; >=10 = 0.02 -> 1000
        assert!((plan.expected_loss.to_f64() - (0.12 * 500.0 + 0.06 * 1_000.0 + 0.02 * 1_000.0)).abs() < 1e-6);
    }
}
