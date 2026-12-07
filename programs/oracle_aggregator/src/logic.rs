//! Pure, host-testable logic for the aggregator. The instruction handlers
//! only move data between accounts and these functions.

use canary_math::{Fp, MathError};

/// Prices are stored as i64 with 9 decimals in zero-copy accounts.
pub const PRICE_DECIMALS: i32 = 9;

/// Convert `mantissa * 10^expo` to a 9-decimal i64.
pub fn normalize(mantissa: i128, expo: i32) -> Result<i64, MathError> {
    let shift = PRICE_DECIMALS + expo;
    let v = if shift >= 0 {
        mantissa.checked_mul(10i128.checked_pow(shift as u32).ok_or(MathError::Overflow)?).ok_or(MathError::Overflow)?
    } else {
        mantissa / 10i128.checked_pow((-shift) as u32).ok_or(MathError::Overflow)?
    };
    i64::try_from(v).map_err(|_| MathError::Overflow)
}

/// |trading - reference| / reference in basis points (rounded down).
pub fn deviation_bps(trading: i64, reference: i64) -> Result<u32, MathError> {
    if reference <= 0 || trading <= 0 {
        return Err(MathError::InvalidInput);
    }
    let diff = (trading as i128 - reference as i128).unsigned_abs();
    let bps = diff.checked_mul(10_000).ok_or(MathError::Overflow)? / reference as u128;
    u32::try_from(bps.min(u32::MAX as u128)).map_err(|_| MathError::Overflow)
}

/// conf / price in basis points.
pub fn conf_bps(price: i64, conf: u64) -> Result<u32, MathError> {
    if price <= 0 {
        return Err(MathError::InvalidInput);
    }
    let bps = (conf as u128).checked_mul(10_000).ok_or(MathError::Overflow)? / price as u128;
    Ok(bps.min(u32::MAX as u128) as u32)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reject {
    Stale,
    ConfidenceTooWide,
    NonPositive,
}

/// Accept or reject a trading-feed price.
pub fn check_trading(price: i64, conf_bps: u32, age_secs: i64, max_age: i64, max_conf_bps: u32) -> Result<(), Reject> {
    if price <= 0 {
        return Err(Reject::NonPositive);
    }
    if age_secs > max_age || age_secs < 0 {
        return Err(Reject::Stale);
    }
    if conf_bps > max_conf_bps {
        return Err(Reject::ConfidenceTooWide);
    }
    Ok(())
}

/// Streak of consecutive updates with deviation above `alert_bps`.
pub fn next_streak(prev: u16, dev_bps: u32, alert_bps: u32) -> u16 {
    if dev_bps > alert_bps {
        prev.saturating_add(1)
    } else {
        0
    }
}

/// A canary window's running maximum. Updated by every accepted
/// observation whose timestamp lies inside `[start, end)`.
pub fn update_window_max(start: i64, end: i64, ts: i64, cur_max: u32, dev_bps: u32) -> u32 {
    if ts >= start && ts < end {
        cur_max.max(dev_bps)
    } else {
        cur_max
    }
}

/// Stake-weighted median: the lowest price at which the cumulative weight
/// reaches half of the total. Sources with zero weight are ignored. Sorts the
/// slice in place.
pub fn weighted_median(src: &mut [(i64, u64)]) -> Option<i64> {
    src.sort_unstable_by_key(|s| s.0);
    let total: u128 = src.iter().map(|s| s.1 as u128).sum();
    if total == 0 {
        return None;
    }
    let mut acc: u128 = 0;
    for &(price, w) in src.iter() {
        acc += w as u128;
        if acc * 2 >= total {
            return Some(price);
        }
    }
    None
}

/// A publisher's strike count after one update: one more if its price sits
/// more than `bound_bps` from the median, otherwise reset.
pub fn next_strikes(prev: u16, price: i64, median: i64, bound_bps: u32) -> u16 {
    match deviation_bps(price, median) {
        Ok(d) if d <= bound_bps => 0,
        _ => prev.saturating_add(1),
    }
}

/// Fixed-point view for the risk controller.
/// Time-weighted average price over `[start, end]` from `(ts, price)`
/// observations in time order. Each observation stands until the next one
/// (the last until `end`). An observation before `start` counts from `start`.
/// If nothing stands inside the window, the latest price at or before `end`
/// is returned. None without any usable observation.
pub fn twap(obs: &[(i64, i64)], start: i64, end: i64) -> Option<i64> {
    let mut sum: i128 = 0;
    let mut weight: i128 = 0;
    let mut last: Option<i64> = None;
    for (k, &(ts, px)) in obs.iter().enumerate() {
        if px <= 0 || ts > end {
            continue;
        }
        last = Some(px);
        let until = obs[k + 1..].iter().find(|o| o.1 > 0).map(|o| o.0).unwrap_or(end).min(end);
        let from = ts.max(start);
        if until > from {
            sum += px as i128 * (until - from) as i128;
            weight += (until - from) as i128;
        }
    }
    if weight > 0 {
        Some((sum / weight) as i64)
    } else {
        last
    }
}

pub fn bps_to_fp(bps: u32) -> Fp {
    Fp::from_bps(bps as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_pyth_and_switchboard() {
        // Pyth: 15_034_000_000 * 10^-8 = 150.34
        assert_eq!(normalize(15_034_000_000, -8).unwrap(), 150_340_000_000);
        // Switchboard: 18-decimal Decimal mantissa
        assert_eq!(normalize(150_340_000_000_000_000_000, -18).unwrap(), 150_340_000_000);
        assert!(normalize(i128::MAX, 0).is_err());
    }

    #[test]
    fn deviation_and_conf() {
        assert_eq!(deviation_bps(107_000_000_000, 100_000_000_000).unwrap(), 700);
        assert_eq!(deviation_bps(93_000_000_000, 100_000_000_000).unwrap(), 700);
        assert!(deviation_bps(1, 0).is_err());
        assert_eq!(conf_bps(100_000_000_000, 50_000_000).unwrap(), 5);
    }

    #[test]
    fn rejection_rules() {
        assert_eq!(check_trading(100, 5, 10, 30, 50), Ok(()));
        assert_eq!(check_trading(100, 5, 31, 30, 50), Err(Reject::Stale));
        assert_eq!(check_trading(100, 51, 1, 30, 50), Err(Reject::ConfidenceTooWide));
        assert_eq!(check_trading(0, 1, 1, 30, 50), Err(Reject::NonPositive));
        assert_eq!(check_trading(100, 1, -5, 30, 50), Err(Reject::Stale), "future timestamps rejected");
    }

    #[test]
    fn stake_weighted_median() {
        // One heavy honest publisher outweighs two light liars.
        let mut v = [(150, 1), (100, 10), (151, 1)];
        assert_eq!(weighted_median(&mut v), Some(100));
        // Equal weights: the lower middle.
        let mut v = [(3, 1), (1, 1), (2, 1), (4, 1)];
        assert_eq!(weighted_median(&mut v), Some(2));
        let mut v = [(7, 5)];
        assert_eq!(weighted_median(&mut v), Some(7));
        let mut v = [(7, 0)];
        assert_eq!(weighted_median(&mut v), None);
        assert_eq!(weighted_median(&mut []), None);
        // A majority of stake decides even against many sources.
        let mut v = [(90, 1), (91, 1), (92, 1), (110, 4)];
        assert_eq!(weighted_median(&mut v), Some(110));
    }

    #[test]
    fn strikes_count_sustained_deviation() {
        assert_eq!(next_strikes(0, 103, 100, 200), 1);
        assert_eq!(next_strikes(4, 103, 100, 200), 5);
        assert_eq!(next_strikes(4, 101, 100, 200), 0);
        assert_eq!(next_strikes(u16::MAX, 200, 100, 200), u16::MAX);
    }

    #[test]
    fn windows_and_streaks() {
        assert_eq!(update_window_max(100, 200, 150, 10, 30), 30);
        assert_eq!(update_window_max(100, 200, 200, 10, 30), 10, "end is exclusive");
        assert_eq!(update_window_max(100, 200, 99, 10, 30), 10);
        assert_eq!(next_streak(3, 250, 200), 4);
        assert_eq!(next_streak(3, 150, 200), 0);
    }

    #[test]
    fn time_weighted_average() {
        // 100 for 10s, 110 for 30s inside [0, 40].
        assert_eq!(twap(&[(0, 100), (10, 110)], 0, 40), Some(107));
        // An observation before the window counts from its start.
        assert_eq!(twap(&[(-50, 100), (20, 200)], 0, 40), Some(150));
        // Nothing inside: the latest price.
        assert_eq!(twap(&[(-50, 100), (-10, 90)], 0, 0), Some(90));
        // Observations after the end are ignored, zero prices skipped.
        assert_eq!(twap(&[(0, 100), (5, 0), (50, 300)], 0, 40), Some(100));
        assert_eq!(twap(&[], 0, 40), None);
    }

}
