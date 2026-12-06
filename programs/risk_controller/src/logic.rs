//! Host-testable glue between on-chain accounts and the canary-math risk
//! engine.

use canary::{Pool, STATUS_OPEN};
use canary_math::controller::Limits;
use canary_math::surface::FeedSignals;
use canary_math::{Fp, MResult};

/// Live feed signals from the aggregator's public health record.
pub fn signals(deviation_bps: u32, conf_bps: u32, last_ts: i64, now: i64, streak: u16) -> FeedSignals {
    FeedSignals {
        deviation: Fp::from_bps(deviation_bps as i64),
        conf_ratio: Fp::from_bps(conf_bps as i64),
        staleness_secs: if last_ts == 0 { u32::MAX } else { (now - last_ts).clamp(0, u32::MAX as i64) as u32 },
        divergence_streak: streak,
    }
}

/// YES probability and depth of a canary pool, or `None` if the pool is not
/// currently informative (frozen, settled, or past its freeze time). A
/// missing cell falls back to its baseline in the score.
pub fn pool_cell(pool: &Pool, now: i64) -> MResult<Option<(Fp, Fp)>> {
    if pool.status != STATUS_OPEN || now >= pool.window_end - pool.freeze_secs {
        return Ok(None);
    }
    // Read through the pool's AMM backend; a pool whose backend is not
    // available in this build is treated like a missing cell.
    let Ok(mut book) = canary::backend::load(pool) else { return Ok(None) };
    book.decay_to(now)?;
    Ok(Some((book.price_yes()?, book.depth()?)))
}

/// Limits stored on chain as raw fixed point.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RawLimits {
    pub max_leverage: i128,
    pub oi_cap: i128,
    pub account_cap: i128,
    pub margin_mult: i128,
    pub reduce_only: bool,
}

impl From<Limits> for RawLimits {
    fn from(l: Limits) -> Self {
        RawLimits {
            max_leverage: l.max_leverage.raw(),
            oi_cap: l.oi_cap.raw(),
            account_cap: l.account_cap.raw(),
            margin_mult: l.margin_mult.raw(),
            reduce_only: l.reduce_only,
        }
    }
}

impl From<RawLimits> for Limits {
    fn from(r: RawLimits) -> Self {
        Limits {
            max_leverage: Fp(r.max_leverage),
            oi_cap: Fp(r.oi_cap),
            account_cap: Fp(r.account_cap),
            margin_mult: Fp(r.margin_mult),
            reduce_only: r.reduce_only,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use canary_math::controller::{ControllerParams, ControllerState, RiskState};
    use canary_math::surface::{feed_risk_score, ScoreParams, Surface};

    fn surface(prob: f64, depth: i64) -> Surface {
        let mut s = Surface::new(&[200, 500, 1_000], &[900, 3_600, 14_400]).unwrap();
        for i in 0..3 {
            for j in 0..3 {
                s.set(i, j, Fp::from_f64(prob / (i + 1) as f64), Fp::from_int(depth)).unwrap();
            }
        }
        s
    }

    #[test]
    fn stale_feed_is_maximal_risk() {
        let s = surface(0.01, 5_000);
        let p = ScoreParams::default_for(&s);
        let sig = signals(0, 5, 100, 1_000, 0);
        assert!(feed_risk_score(&s, &sig, &p).unwrap().stale_override);
        let never = signals(0, 5, 0, 1_000, 0);
        assert_eq!(never.staleness_secs, u32::MAX);
    }

    #[test]
    fn escalates_on_deep_odds_but_not_on_thin_odds() {
        let params = ControllerParams::default_perp(Fp::from_int(60_000_000), Fp::from_int(30_000_000));
        let run = |depth: i64| {
            let s = surface(0.9, depth);
            let sp = ScoreParams::default_for(&s);
            let sig = signals(50, 5, 999, 1_000, 0);
            let mut st = ControllerState::new(&params).unwrap();
            for k in 1..=20u64 {
                let score = feed_risk_score(&s, &sig, &sp).unwrap().score;
                st.step(score, k * 10, &params).unwrap();
            }
            st
        };
        let deep = run(50_000);
        let thin = run(10);
        // The surface term carries at most 60% of the score, so deep canary
        // odds alone (with a quiet live feed) reach Elevated; Critical also
        // needs live divergence. Thin odds are pulled to baseline.
        assert_eq!(deep.state, RiskState::Elevated);
        assert_eq!(thin.state, RiskState::Normal);
        assert!(deep.limits.max_leverage < thin.limits.max_leverage);
        let raw: RawLimits = deep.limits.into();
        assert_eq!(Limits::from(raw), deep.limits);
    }
}
