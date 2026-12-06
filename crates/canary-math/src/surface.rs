//! The feed risk surface: canary probabilities over a grid of drift
//! thresholds and horizons, its arbitrage constraints, and the single
//! liquidity-weighted feed risk score derived from it.
//!
//! Grid convention: row `i` is threshold `thresholds[i]` (ascending), column
//! `j` is horizon `horizons[j]` (ascending). No-arbitrage requires
//!
//! - `p[i][j] >= p[i+1][j]`: a larger drift cannot be more likely at the same horizon;
//! - `p[i][j] <= p[i][j+1]`: a longer window cannot be less likely at the same threshold.
//!
//! The grid is fixed-size (`MAX_DIM` x `MAX_DIM`) so it can live in a
//! zero-copy account without heap allocation.

use crate::{Fp, MResult, MathError};

pub const MAX_DIM: usize = 6;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Surface {
    pub n_thresholds: u8,
    pub n_horizons: u8,
    pub thresholds_bps: [u32; MAX_DIM],
    pub horizons_secs: [u32; MAX_DIM],
    /// Canary YES price (probability) per cell.
    pub prob: [[Fp; MAX_DIM]; MAX_DIM],
    /// AMM depth per cell (collateral to move the price five points).
    pub depth: [[Fp; MAX_DIM]; MAX_DIM],
}

impl Surface {
    pub fn new(thresholds_bps: &[u32], horizons_secs: &[u32]) -> MResult<Surface> {
        let (nt, nh) = (thresholds_bps.len(), horizons_secs.len());
        if nt == 0 || nh == 0 || nt > MAX_DIM || nh > MAX_DIM {
            return Err(MathError::InvalidInput);
        }
        if thresholds_bps.windows(2).any(|w| w[0] >= w[1]) || horizons_secs.windows(2).any(|w| w[0] >= w[1]) {
            return Err(MathError::InvalidInput);
        }
        let mut s = Surface {
            n_thresholds: nt as u8,
            n_horizons: nh as u8,
            thresholds_bps: [0; MAX_DIM],
            horizons_secs: [0; MAX_DIM],
            prob: [[Fp::ZERO; MAX_DIM]; MAX_DIM],
            depth: [[Fp::ZERO; MAX_DIM]; MAX_DIM],
        };
        s.thresholds_bps[..nt].copy_from_slice(thresholds_bps);
        s.horizons_secs[..nh].copy_from_slice(horizons_secs);
        Ok(s)
    }

    pub fn nt(&self) -> usize {
        self.n_thresholds as usize
    }

    pub fn nh(&self) -> usize {
        self.n_horizons as usize
    }

    pub fn set(&mut self, i: usize, j: usize, prob: Fp, depth: Fp) -> MResult<()> {
        if i >= self.nt() || j >= self.nh() || prob.is_neg() || prob > Fp::ONE || depth.is_neg() {
            return Err(MathError::InvalidInput);
        }
        self.prob[i][j] = prob;
        self.depth[i][j] = depth;
        Ok(())
    }

    /// Every adjacent pair that breaks a no-arbitrage constraint, with the size
    /// of the break. `(cheap, rich, gap)`: buying YES in `cheap` and selling
    /// YES in `rich` is the arbitrage.
    pub fn violations(&self, tolerance: Fp) -> MResult<Violations> {
        let mut v = Violations::default();
        for i in 0..self.nt() {
            for j in 0..self.nh() {
                // Threshold direction: p[i][j] must be >= p[i+1][j].
                if i + 1 < self.nt() {
                    let gap = self.prob[i + 1][j].sub(self.prob[i][j])?;
                    if gap > tolerance {
                        v.push((i, j), (i + 1, j), gap);
                    }
                }
                // Horizon direction: p[i][j] must be <= p[i][j+1].
                if j + 1 < self.nh() {
                    let gap = self.prob[i][j].sub(self.prob[i][j + 1])?;
                    if gap > tolerance {
                        v.push((i, j + 1), (i, j), gap);
                    }
                }
            }
        }
        Ok(v)
    }

    /// Closest monotone surface in depth-weighted least squares, by
    /// alternating weighted pool-adjacent-violators over rows and columns.
    /// Deep canaries move least; thin ones are pulled to their neighbours.
    pub fn project_monotone(&self, iterations: usize) -> MResult<Surface> {
        let mut out = *self;
        let (nt, nh) = (self.nt(), self.nh());
        let floor_w = Fp::from_f64(1e-6);
        for _ in 0..iterations {
            // Columns: along thresholds, non-increasing.
            for j in 0..nh {
                let mut vals = [Fp::ZERO; MAX_DIM];
                let mut w = [Fp::ZERO; MAX_DIM];
                for i in 0..nt {
                    // Reverse so we fit a non-decreasing sequence.
                    vals[nt - 1 - i] = out.prob[i][j];
                    w[nt - 1 - i] = out.depth[i][j].max(floor_w);
                }
                pava(&mut vals[..nt], &w[..nt])?;
                for i in 0..nt {
                    out.prob[i][j] = vals[nt - 1 - i];
                }
            }
            // Rows: along horizons, non-decreasing.
            for i in 0..nt {
                let mut vals = [Fp::ZERO; MAX_DIM];
                let mut w = [Fp::ZERO; MAX_DIM];
                for j in 0..nh {
                    vals[j] = out.prob[i][j];
                    w[j] = out.depth[i][j].max(floor_w);
                }
                pava(&mut vals[..nh], &w[..nh])?;
                out.prob[i][..nh].copy_from_slice(&vals[..nh]);
            }
            if out.violations(Fp::ZERO)?.count == 0 {
                return Ok(out);
            }
        }
        // Alternating projections can converge slowly when depths differ by
        // orders of magnitude. Finish with an exact repair sweep: walking rows
        // top to bottom and columns left to right, clamp each cell into
        // [left neighbour, upper neighbour]. The interval is never empty since
        // p[i][j-1] <= p[i-1][j-1] <= p[i-1][j] after earlier steps, so the
        // result satisfies both constraints everywhere.
        for i in 0..nt {
            for j in 0..nh {
                let mut v = out.prob[i][j];
                if j > 0 {
                    v = v.max(out.prob[i][j - 1]);
                }
                if i > 0 {
                    v = v.min(out.prob[i - 1][j]);
                }
                out.prob[i][j] = v;
            }
        }
        Ok(out)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Violation {
    pub cheap: (u8, u8),
    pub rich: (u8, u8),
    pub gap: Fp,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Violations {
    pub count: u8,
    pub max_gap: Fp,
    /// The largest violations, worst first.
    pub top: [Violation; 4],
}

impl Violations {
    fn push(&mut self, cheap: (usize, usize), rich: (usize, usize), gap: Fp) {
        self.count = self.count.saturating_add(1);
        self.max_gap = self.max_gap.max(gap);
        let v = Violation { cheap: (cheap.0 as u8, cheap.1 as u8), rich: (rich.0 as u8, rich.1 as u8), gap };
        // Insertion into the fixed top list, kept sorted by gap descending.
        let mut k = self.top.len();
        while k > 0 && self.top[k - 1].gap < gap {
            k -= 1;
        }
        if k < self.top.len() {
            for m in (k + 1..self.top.len()).rev() {
                self.top[m] = self.top[m - 1];
            }
            self.top[k] = v;
        }
    }
}

/// Weighted pool-adjacent-violators: in-place non-decreasing fit.
pub fn pava(vals: &mut [Fp], w: &[Fp]) -> MResult<()> {
    let n = vals.len();
    if n != w.len() || n > MAX_DIM {
        return Err(MathError::InvalidInput);
    }
    // Blocks: (weighted mean, total weight, length).
    let mut mean = [Fp::ZERO; MAX_DIM];
    let mut wt = [Fp::ZERO; MAX_DIM];
    let mut len = [0usize; MAX_DIM];
    let mut b = 0usize;
    for k in 0..n {
        mean[b] = vals[k];
        wt[b] = w[k];
        len[b] = 1;
        b += 1;
        while b >= 2 && mean[b - 2] > mean[b - 1] {
            let tw = wt[b - 2].add(wt[b - 1])?;
            let num = mean[b - 2].mul_down(wt[b - 2])?.add(mean[b - 1].mul_down(wt[b - 1])?)?;
            mean[b - 2] = num.div_down(tw)?;
            wt[b - 2] = tw;
            len[b - 2] += len[b - 1];
            b -= 1;
        }
    }
    let mut k = 0;
    for blk in 0..b {
        for _ in 0..len[blk] {
            vals[k] = mean[blk];
            k += 1;
        }
    }
    Ok(())
}

/// Live oracle health signals from the aggregator.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct FeedSignals {
    /// |trading - reference| / reference.
    pub deviation: Fp,
    /// confidence / price of the trading feed.
    pub conf_ratio: Fp,
    /// Seconds since the last accepted trading price.
    pub staleness_secs: u32,
    /// Consecutive updates with deviation above the alert level.
    pub divergence_streak: u16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct ScoreParams {
    /// Depth at which a canary carries half its weight; thinner canaries are
    /// pulled toward their baseline probability.
    pub depth_half: Fp,
    /// Baseline ("quiet market") probability per cell.
    pub baseline: [[Fp; MAX_DIM]; MAX_DIM],
    /// Weight of the surface term vs. the live feed signals.
    pub w_surface: Fp,
    pub w_deviation: Fp,
    pub w_conf: Fp,
    pub w_streak: Fp,
    /// Deviation at which the deviation signal saturates.
    pub deviation_full: Fp,
    /// Confidence ratio at which the confidence signal saturates.
    pub conf_full: Fp,
    /// Streak length at which the streak signal saturates.
    pub streak_full: u16,
    /// Staleness that alone forces the score to 1.
    pub stale_max_secs: u32,
}

impl ScoreParams {
    /// Defaults with a baseline that decreases with threshold and increases
    /// with horizon, `base * horizon_factor / threshold_factor`.
    pub fn default_for(s: &Surface) -> ScoreParams {
        let mut baseline = [[Fp::ZERO; MAX_DIM]; MAX_DIM];
        for (i, row) in baseline.iter_mut().enumerate().take(s.nt()) {
            for (j, cell) in row.iter_mut().enumerate().take(s.nh()) {
                let t = (s.thresholds_bps[i].max(1)) as f64 / 10_000.0;
                let h = s.horizons_secs[j].max(1) as f64 / 3_600.0;
                // Quiet-market drift odds: small for big thresholds, grows with sqrt(horizon).
                let p = (0.08 * h.sqrt() * 0.02 / t).clamp(0.002, 0.5);
                *cell = Fp::from_f64(p);
            }
        }
        ScoreParams {
            depth_half: Fp::from_int(2_000),
            baseline,
            w_surface: Fp::from_f64(0.6),
            w_deviation: Fp::from_f64(0.25),
            w_conf: Fp::from_f64(0.1),
            w_streak: Fp::from_f64(0.05),
            deviation_full: Fp::from_bps(500),
            conf_full: Fp::from_bps(200),
            streak_full: 20,
            stale_max_secs: 60,
        }
    }
}

/// Cell weight in the score integral. Short horizons and large thresholds
/// matter most: a 10% drift within 15 minutes is the event that bankrupts
/// a vault. Weight = threshold_bps / sqrt(horizon_minutes).
pub fn cell_weight(threshold_bps: u32, horizon_secs: u32) -> MResult<Fp> {
    let minutes = Fp::from_ratio(horizon_secs.max(60) as i128, 60)?;
    Fp::from_ratio(threshold_bps as i128, 100)?.div_down(minutes.sqrt()?)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct ScoreBreakdown {
    pub surface: Fp,
    pub deviation: Fp,
    pub conf: Fp,
    pub streak: Fp,
    pub stale_override: bool,
    /// Final score in [0, 1].
    pub score: Fp,
}

/// Depth-shrunk probability: `(d p + D0 base) / (d + D0)`.
pub fn effective_prob(p: Fp, depth: Fp, baseline: Fp, depth_half: Fp) -> MResult<Fp> {
    let den = depth.add(depth_half)?;
    if den.is_zero() {
        return Ok(baseline);
    }
    depth.mul_down(p)?.add(depth_half.mul_down(baseline)?)?.div_down(den)
}

/// The feed risk score. The surface term is the weighted mean excess
/// probability over baseline, normalized to [0, 1], computed on the monotone
/// projection of the surface so a single mispriced canary cannot spike it.
pub fn feed_risk_score(s: &Surface, sig: &FeedSignals, p: &ScoreParams) -> MResult<ScoreBreakdown> {
    let proj = s.project_monotone(8)?;
    let mut num = Fp::ZERO;
    let mut den = Fp::ZERO;
    for i in 0..s.nt() {
        for j in 0..s.nh() {
            let w = cell_weight(s.thresholds_bps[i], s.horizons_secs[j])?;
            let base = p.baseline[i][j];
            let eff = effective_prob(proj.prob[i][j], s.depth[i][j], base, p.depth_half)?;
            let headroom = Fp::ONE.sub(base)?;
            if headroom.raw() <= 0 {
                continue;
            }
            let excess = eff.sub(base)?.max(Fp::ZERO).div_down(headroom)?;
            num = num.add(w.mul_down(excess)?)?;
            den = den.add(w)?;
        }
    }
    let surface = if den.is_zero() { Fp::ZERO } else { num.div_down(den)?.clamp(Fp::ZERO, Fp::ONE) };
    let sat = |x: Fp, full: Fp| -> MResult<Fp> {
        if full.raw() <= 0 {
            return Ok(Fp::ZERO);
        }
        Ok(x.div_down(full)?.clamp(Fp::ZERO, Fp::ONE))
    };
    let deviation = sat(sig.deviation, p.deviation_full)?;
    let conf = sat(sig.conf_ratio, p.conf_full)?;
    let streak = sat(Fp::from_int(sig.divergence_streak as i64), Fp::from_int(p.streak_full as i64))?;
    let wsum = p.w_surface.add(p.w_deviation)?.add(p.w_conf)?.add(p.w_streak)?;
    if wsum.raw() <= 0 {
        return Err(MathError::InvalidInput);
    }
    let blended = p
        .w_surface
        .mul_down(surface)?
        .add(p.w_deviation.mul_down(deviation)?)?
        .add(p.w_conf.mul_down(conf)?)?
        .add(p.w_streak.mul_down(streak)?)?
        .div_down(wsum)?;
    // Any single live signal at saturation is itself a strong reading: take
    // the max of the blend and a scaled version of the strongest live signal
    // so a feed that is already 5% off is never averaged away.
    let live_max = deviation.max(conf);
    let stale_override = sig.staleness_secs >= p.stale_max_secs;
    let score = if stale_override { Fp::ONE } else { blended.max(live_max.mul_down(Fp::from_f64(0.85))?).clamp(Fp::ZERO, Fp::ONE) };
    Ok(ScoreBreakdown { surface, deviation, conf, streak, stale_override, score })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grid() -> Surface {
        let mut s = Surface::new(&[200, 500, 1_000], &[900, 3_600, 14_400]).unwrap();
        let p = [[0.10, 0.20, 0.35], [0.03, 0.08, 0.15], [0.01, 0.02, 0.05]];
        for i in 0..3 {
            for j in 0..3 {
                s.set(i, j, Fp::from_f64(p[i][j]), Fp::from_int(5_000)).unwrap();
            }
        }
        s
    }

    #[test]
    fn rejects_bad_grids() {
        assert!(Surface::new(&[500, 200], &[900]).is_err());
        assert!(Surface::new(&[], &[900]).is_err());
        assert!(Surface::new(&[1, 2, 3, 4, 5, 6, 7], &[900]).is_err());
        let mut s = grid();
        assert!(s.set(0, 0, Fp::from_f64(1.1), Fp::ZERO).is_err());
        assert!(s.set(5, 0, Fp::HALF, Fp::ZERO).is_err());
    }

    #[test]
    fn consistent_grid_has_no_violations() {
        assert_eq!(grid().violations(Fp::ZERO).unwrap().count, 0);
    }

    #[test]
    fn detects_and_projects_violations() {
        let mut s = grid();
        // 10% drift priced above 5% drift at 1h: arbitrage.
        s.set(2, 1, Fp::from_f64(0.12), Fp::from_int(100)).unwrap();
        let v = s.violations(Fp::ZERO).unwrap();
        assert!(v.count >= 1);
        assert_eq!(v.top[0].rich, (2, 1));
        let p = s.project_monotone(20).unwrap();
        assert_eq!(p.violations(Fp(1_000)).unwrap().count, 0);
        // The thin cell moved much more than the deep one.
        let thin_move = (p.prob[2][1].to_f64() - 0.12).abs();
        let deep_move = (p.prob[1][1].to_f64() - 0.08).abs();
        assert!(thin_move > 10.0 * deep_move);
    }

    #[test]
    fn pava_basic() {
        let mut v = [Fp::from_int(1), Fp::from_int(3), Fp::from_int(2), Fp::from_int(4)];
        pava(&mut v, &[Fp::ONE; 4]).unwrap();
        assert_eq!(v, [Fp::from_int(1), Fp::from_f64(2.5), Fp::from_f64(2.5), Fp::from_int(4)]);
    }

    #[test]
    fn score_rises_with_canary_odds_and_ignores_thin_spikes() {
        let s = grid();
        let p = ScoreParams::default_for(&s);
        let quiet = feed_risk_score(&s, &FeedSignals::default(), &p).unwrap().score;

        let mut hot = s;
        for j in 0..3 {
            hot.set(0, j, Fp::from_f64(0.7), Fp::from_int(5_000)).unwrap();
            hot.set(1, j, Fp::from_f64(0.5), Fp::from_int(5_000)).unwrap();
            hot.set(2, j, Fp::from_f64(0.3), Fp::from_int(5_000)).unwrap();
        }
        let hot_score = feed_risk_score(&hot, &FeedSignals::default(), &p).unwrap().score;
        assert!(hot_score > quiet.add(Fp::from_f64(0.15)).unwrap(), "deep odds move the score: {quiet} -> {hot_score}");

        let mut thin = s;
        for i in 0..3 {
            for j in 0..3 {
                thin.set(i, j, Fp::from_f64(0.9), Fp::from_int(20)).unwrap();
            }
        }
        let thin_score = feed_risk_score(&thin, &FeedSignals::default(), &p).unwrap().score;
        assert!(thin_score < quiet.add(Fp::from_f64(0.02)).unwrap(), "thin odds barely move it: {thin_score}");
    }

    #[test]
    fn live_signals_and_staleness() {
        let s = grid();
        let p = ScoreParams::default_for(&s);
        let sig = FeedSignals { deviation: Fp::from_bps(500), ..Default::default() };
        let b = feed_risk_score(&s, &sig, &p).unwrap();
        assert!(b.score >= Fp::from_f64(0.85));
        let stale = FeedSignals { staleness_secs: 120, ..Default::default() };
        let b = feed_risk_score(&s, &stale, &p).unwrap();
        assert!(b.stale_override && b.score == Fp::ONE);
    }
}
