//! Mark price: EMA-smoothed blend of order book mid and oracle index,
//! bounded by the oracle confidence interval.
//!
//! `mark = index + ema(basis)` where `basis = w * (mid - index)`. Smoothing the
//! basis rather than the price means the mark follows the index immediately
//! and only the book's opinion is slowed down. The result is clamped to
//! `index +/- conf_mult * conf`, so a thin book cannot drag the mark far from
//! the oracle.

use crate::{Fp, MResult};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct MarkParams {
    /// EMA weight on the newest basis observation, per update.
    pub alpha: Fp,
    /// Weight of the book in the blend.
    pub book_weight: Fp,
    /// Mark stays within index +/- conf_mult * confidence.
    pub conf_mult: Fp,
    /// Floor on the band, as a fraction of index, for feeds reporting tiny conf.
    pub min_band: Fp,
}

impl Default for MarkParams {
    fn default() -> Self {
        MarkParams {
            alpha: Fp::from_f64(0.2),
            book_weight: Fp::from_f64(0.5),
            conf_mult: Fp::from_int(3),
            min_band: Fp::from_bps(10),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct MarkState {
    pub ema_basis: Fp,
    pub mark: Fp,
}

impl MarkState {
    /// Update with the latest index, its confidence and the book mid if any.
    pub fn update(&mut self, index: Fp, conf: Fp, mid: Option<Fp>, p: &MarkParams) -> MResult<Fp> {
        let basis = match mid {
            Some(m) => m.sub(index)?.mul_down(p.book_weight)?,
            None => Fp::ZERO,
        };
        self.ema_basis = Fp::lerp(self.ema_basis, basis, p.alpha)?;
        let band = conf.mul_down(p.conf_mult)?.max(index.mul_down(p.min_band)?);
        let lo = index.sub(band)?;
        let hi = index.add(band)?;
        self.mark = index.add(self.ema_basis)?.clamp(lo, hi);
        Ok(self.mark)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_index_without_book() {
        let mut s = MarkState::default();
        let p = MarkParams::default();
        assert_eq!(s.update(Fp::from_int(150), Fp::from_f64(0.1), None, &p).unwrap(), Fp::from_int(150));
    }

    #[test]
    fn book_basis_is_smoothed_and_bounded() {
        let mut s = MarkState::default();
        let p = MarkParams::default();
        let idx = Fp::from_int(100);
        let conf = Fp::from_f64(0.05);
        let m1 = s.update(idx, conf, Some(Fp::from_int(101)), &p).unwrap();
        assert!((m1.to_f64() - 100.1).abs() < 1e-9, "0.2 * 0.5 * 1.0");
        // A wild mid cannot move mark beyond the confidence band (min band 10bps = 0.1, 3*conf = 0.15).
        for _ in 0..50 {
            s.update(idx, conf, Some(Fp::from_int(130)), &p).unwrap();
        }
        assert_eq!(s.mark, Fp::from_f64(100.15));
    }
}
