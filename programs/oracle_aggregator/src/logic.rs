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

/// Fixed-point view for the risk controller.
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
    fn windows_and_streaks() {
        assert_eq!(update_window_max(100, 200, 150, 10, 30), 30);
        assert_eq!(update_window_max(100, 200, 200, 10, 30), 10, "end is exclusive");
        assert_eq!(update_window_max(100, 200, 99, 10, 30), 10);
        assert_eq!(next_streak(3, 250, 200), 4);
        assert_eq!(next_streak(3, 150, 200), 0);
    }
}
