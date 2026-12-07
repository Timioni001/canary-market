// Proof of Risk (U12): the surface term of the Canary Score for the
// standard 3 x 3 canary grid (drifts of 2%, 5% and 10% within 15 minutes,
// 1 hour and 4 hours), in integer basis points.
//
// Public inputs are the YES odds (bps) and depth (whole collateral units) of
// each cell, row-major by threshold then horizon, exactly as the risk
// controller reads them from the canary pools on chain. The return value,
// also public, is the surface score in bps. The same formula is in
// crates/canary-math/src/zk.rs; both test suites share the vectors below.
//
//   envelope[i][j] = max of odds[i2][j2] over i2 >= i and j2 <= j
//                    (a drift past 10% is also a drift past 5%, and what
//                    happens within 15 minutes also happens within 1 hour)
//   eff            = (depth * envelope + D0 * base) / (depth + D0)
//   excess         = max(eff - base, 0) * 10,000 / (10,000 - base)
//   surface        = sum(weight * excess) / sum(weight)

global N: u32 = 9;
global D0: u64 = 2000;
global MAX_DEPTH: u64 = 1099511627776; // 2^40
// Quiet-market baseline odds per cell, bps.
global BASE: [u64; 9] = [400, 800, 1600, 160, 320, 640, 80, 160, 320];
// threshold_bps / 100 / sqrt(horizon_minutes), times 1,000, rounded.
global WEIGHT: [u64; 9] = [516, 258, 129, 1291, 645, 323, 2582, 1291, 645];

fn surface_bps(odds: [u64; 9], depth: [u64; 9]) -> u64 {
    let mut num: u64 = 0;
    let mut den: u64 = 0;
    for k in 0..N {
        assert(odds[k] <= 10000);
        assert(depth[k] < MAX_DEPTH);
    }
    for i in 0..3 {
        for j in 0..3 {
            let mut env: u64 = 0;
            for i2 in 0..3 {
                for j2 in 0..3 {
                    if (i2 >= i) & (j2 <= j) {
                        let v = odds[i2 * 3 + j2];
                        if v > env {
                            env = v;
                        }
                    }
                }
            }
            let k = i * 3 + j;
            let base = BASE[k];
            let d = depth[k];
            let eff = (d * env + D0 * base) / (d + D0);
            let excess = if eff > base { (eff - base) * 10000 / (10000 - base) } else { 0 };
            num += WEIGHT[k] * excess;
            den += WEIGHT[k];
        }
    }
    num / den
}

fn main(odds: pub [u64; 9], depth: pub [u64; 9]) -> pub u64 {
    surface_bps(odds, depth)
}

#[test]
fn quiet_grid_scores_zero() {
    assert(main(BASE, [5000; 9]) == 0);
}

#[test]
fn vectors_match_the_rust_reference() {
    // Shared with crates/canary-math/src/zk.rs.
    assert(main([1000, 2000, 3500, 300, 800, 1500, 100, 200, 500], [5000; 9]) == 182);
    assert(main([9000, 9000, 9500, 6000, 7000, 8000, 4000, 5000, 6000], [20000; 9]) == 5103);
    assert(main([400, 800, 1600, 9000, 320, 640, 80, 160, 320], [0, 0, 0, 100000, 0, 0, 0, 0, 0]) == 1480);
}

#[test(should_fail)]
fn odds_above_one_fail() {
    let _ = main([10001, 0, 0, 0, 0, 0, 0, 0, 0], [0; 9]);
}
