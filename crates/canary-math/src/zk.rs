//! Proof of Risk (U12): the integer surface formula of the Noir circuit in
//! `zk/risk_score`, for the standard 3 x 3 grid. Odds are bps, depth whole
//! collateral units, both row-major by threshold then horizon. The circuit,
//! `client/zk.ts` and this module share the test vectors below.

const D0: u64 = 2_000;
/// Quiet-market baseline odds per cell, bps.
pub const BASE: [u64; 9] = [400, 800, 1_600, 160, 320, 640, 80, 160, 320];
/// threshold_bps / 100 / sqrt(horizon_minutes), times 1,000, rounded.
pub const WEIGHT: [u64; 9] = [516, 258, 129, 1_291, 645, 323, 2_582, 1_291, 645];

/// Surface term of the Canary Score in bps. `None` if an input is out of
/// the circuit's range (odds above 10,000 or depth of 2^40 or more).
pub fn surface_bps(odds: [u64; 9], depth: [u64; 9]) -> Option<u64> {
    if odds.iter().any(|o| *o > 10_000) || depth.iter().any(|d| *d >= 1 << 40) {
        return None;
    }
    let (mut num, mut den) = (0u64, 0u64);
    for i in 0..3 {
        for j in 0..3 {
            // A drift past a larger threshold, or within a shorter horizon,
            // implies this cell: take the largest such odds.
            let env = (i..3).flat_map(|i2| (0..=j).map(move |j2| odds[i2 * 3 + j2])).max().unwrap_or(0);
            let k = i * 3 + j;
            let eff = (depth[k] * env + D0 * BASE[k]) / (depth[k] + D0);
            let excess = if eff > BASE[k] { (eff - BASE[k]) * 10_000 / (10_000 - BASE[k]) } else { 0 };
            num += WEIGHT[k] * excess;
            den += WEIGHT[k];
        }
    }
    Some(num / den)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vectors_match_the_circuit() {
        assert_eq!(surface_bps(BASE, [5_000; 9]), Some(0));
        assert_eq!(surface_bps([1000, 2000, 3500, 300, 800, 1500, 100, 200, 500], [5_000; 9]), Some(182));
        assert_eq!(surface_bps([9000, 9000, 9500, 6000, 7000, 8000, 4000, 5000, 6000], [20_000; 9]), Some(5103));
        assert_eq!(surface_bps([400, 800, 1600, 9000, 320, 640, 80, 160, 320], [0, 0, 0, 100_000, 0, 0, 0, 0, 0]), Some(1480));
        assert_eq!(surface_bps([10_001, 0, 0, 0, 0, 0, 0, 0, 0], [0; 9]), None);
    }

    #[test]
    fn baselines_and_weights_follow_the_score_params() {
        use crate::surface::{cell_weight, ScoreParams, Surface};
        let s = Surface::new(&[200, 500, 1_000], &[900, 3_600, 14_400]).unwrap();
        let p = ScoreParams::default_for(&s);
        for k in 0..9 {
            let (i, j) = (k / 3, k % 3);
            assert_eq!((p.baseline[i][j].to_f64() * 10_000.0).round() as u64, BASE[k], "base {k}");
            let w = cell_weight(s.thresholds_bps[i], s.horizons_secs[j]).unwrap().to_f64();
            assert_eq!((w * 1_000.0).round() as u64, WEIGHT[k], "weight {k}");
        }
    }
}
