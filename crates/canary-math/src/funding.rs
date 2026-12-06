//! Funding: premium between mark and index, clamped rate, cumulative index.
//!
//! The market keeps one cumulative funding index in quote per unit of base.
//! A position stores the index value at its last touch, and pays
//! `size * (index_now - index_last)` when touched again. Longs pay when mark
//! trades above index. Settling is lazy, so no crank has to visit every
//! position.

use crate::{Fp, MResult, MathError};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct FundingParams {
    /// Seconds over which `max_rate` applies (typically 3600).
    pub interval_secs: i64,
    /// Max absolute funding rate per interval, as a fraction of index.
    pub max_rate: Fp,
    /// Premiums inside +/- this band pay no funding (dead band).
    pub dead_band: Fp,
}

impl Default for FundingParams {
    fn default() -> Self {
        FundingParams { interval_secs: 3_600, max_rate: Fp::from_bps(5), dead_band: Fp::from_bps(1) }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct FundingState {
    /// Cumulative quote paid per unit long since inception.
    pub cumulative: Fp,
    pub last_ts: i64,
}

/// (mark - index) / index
pub fn premium(mark: Fp, index: Fp) -> MResult<Fp> {
    if index.raw() <= 0 {
        return Err(MathError::InvalidInput);
    }
    mark.sub(index)?.div_down(index)
}

/// Funding rate per interval: premium outside the dead band, clamped.
pub fn rate(mark: Fp, index: Fp, p: &FundingParams) -> MResult<Fp> {
    let prem = premium(mark, index)?;
    let shrunk = if prem.abs()? <= p.dead_band {
        Fp::ZERO
    } else if prem.is_neg() {
        prem.add(p.dead_band)?
    } else {
        prem.sub(p.dead_band)?
    };
    Ok(shrunk.clamp(p.max_rate.neg()?, p.max_rate))
}

impl FundingState {
    /// Accrue funding from `last_ts` to `now` at the current rate.
    pub fn accrue(&mut self, mark: Fp, index: Fp, now: i64, p: &FundingParams) -> MResult<Fp> {
        if now <= self.last_ts {
            return Ok(Fp::ZERO);
        }
        if p.interval_secs <= 0 {
            return Err(MathError::InvalidInput);
        }
        let dt = (now - self.last_ts) as i128;
        let r = rate(mark, index, p)?;
        let delta = r.mul_down(index)?.mul_int(dt)?.div_int(p.interval_secs as i128)?;
        self.cumulative = self.cumulative.add(delta)?;
        self.last_ts = now;
        Ok(delta)
    }
}

/// Funding owed by a position of signed base size since `last_cum`. Positive
/// means the position pays. Rounded up (toward positive infinity), so payers
/// round up and receivers round down: the system never pays out more than it
/// collects.
pub fn owed(size: Fp, cum_now: Fp, last_cum: Fp) -> MResult<Fp> {
    size.mul_up(cum_now.sub(last_cum)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rate_clamps_and_dead_band() {
        let p = FundingParams::default();
        let idx = Fp::from_int(100);
        assert_eq!(rate(Fp::from_f64(100.005), idx, &p).unwrap(), Fp::ZERO);
        assert_eq!(rate(Fp::from_int(110), idx, &p).unwrap(), p.max_rate);
        assert_eq!(rate(Fp::from_int(90), idx, &p).unwrap(), p.max_rate.neg().unwrap());
        let r = rate(Fp::from_f64(100.03), idx, &p).unwrap();
        assert!((r.to_f64() - 0.0002).abs() < 1e-9);
    }

    #[test]
    fn accrual_and_settlement_zero_sum_or_house_positive() {
        let p = FundingParams::default();
        let mut s = FundingState::default();
        s.accrue(Fp::from_int(101), Fp::from_int(100), 1_800, &p).unwrap();
        // Half an interval at max rate 5 bps on 100 = 0.025 per unit.
        assert!((s.cumulative.to_f64() - 0.025).abs() < 1e-12);
        let long = owed(Fp::from_f64(3.3333333), s.cumulative, Fp::ZERO).unwrap();
        let short = owed(Fp::from_f64(-3.3333333), s.cumulative, Fp::ZERO).unwrap();
        assert!(long.add(short).unwrap() >= Fp::ZERO, "rounding favors the house");
        assert!(long.raw() > 0 && short.raw() < 0);
    }

    #[test]
    fn no_accrual_backwards() {
        let p = FundingParams::default();
        let mut s = FundingState { cumulative: Fp::ONE, last_ts: 100 };
        assert_eq!(s.accrue(Fp::from_int(2), Fp::ONE, 50, &p).unwrap(), Fp::ZERO);
        assert_eq!(s.cumulative, Fp::ONE);
    }
}
