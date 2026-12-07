//! Mark price: the median of three estimates, capped against its own EMA and
//! bounded by the oracle confidence interval.
//!
//! The three estimates are
//!
//! 1. the oracle index plus an EMA of the book basis (`index + ema(w * (mid - index))`),
//! 2. the order book mid,
//! 3. the independent reference price (the stake-weighted median from the
//!    oracle aggregator).
//!
//! With fewer estimates the median is taken over those present (the mean of
//! two). Smoothing the basis rather than the price means estimate 1 follows
//! the index at once and only the book's opinion is slowed down.
//!
//! Then two guards apply, in order:
//!
//! - the mark may move at most `max_move` away from its own EMA per update;
//! - the mark stays within `index +/- max(conf_mult * conf, min_band * index)`,
//!   so a thin book or a lagging EMA can never drag it far from the oracle.
//!
//! If the book has had no two-sided mid for `stale_secs`, the book is ignored:
//! the basis resets and the mark falls back to the oracle index.

use crate::{Fp, MResult};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct MarkParams {
    /// EMA weight on the newest basis observation, per update.
    pub alpha: Fp,
    /// Weight of the book in the basis.
    pub book_weight: Fp,
    /// Mark stays within index +/- conf_mult * confidence.
    pub conf_mult: Fp,
    /// Floor on the band, as a fraction of index, for feeds reporting tiny conf.
    pub min_band: Fp,
    /// EMA weight of the mark's own EMA, per update.
    pub ema_alpha: Fp,
    /// Largest move away from the mark EMA per update, as a fraction of the EMA.
    pub max_move: Fp,
    /// Without a book mid for this long, the mark falls back to the oracle.
    pub stale_secs: i64,
}

impl Default for MarkParams {
    fn default() -> Self {
        MarkParams {
            alpha: Fp::from_f64(0.2),
            book_weight: Fp::from_f64(0.5),
            conf_mult: Fp::from_int(3),
            min_band: Fp::from_bps(10),
            ema_alpha: Fp::from_f64(0.1),
            max_move: Fp::from_bps(50),
            stale_secs: 30,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct MarkState {
    pub ema_basis: Fp,
    pub mark: Fp,
    /// EMA of the mark. Zero until the first update.
    pub ema_mark: Fp,
    /// Unix seconds of the last update that saw a two-sided book.
    pub last_mid_ts: i64,
}

/// Median of up to three values: the middle one, the mean of two, or the one.
pub fn median3(v: &[Fp]) -> MResult<Fp> {
    let mut s = [Fp::ZERO; 3];
    let n = v.len().min(3);
    s[..n].copy_from_slice(&v[..n]);
    let s = &mut s[..n];
    s.sort();
    match n {
        0 => Err(crate::MathError::InvalidInput),
        1 => Ok(s[0]),
        2 => s[0].add(s[1])?.div_int(2),
        _ => Ok(s[1]),
    }
}

impl MarkState {
    /// Update with the latest index, its confidence, the book mid if any and
    /// the independent reference if any, at unix time `now`.
    pub fn update(&mut self, index: Fp, conf: Fp, mid: Option<Fp>, reference: Option<Fp>, now: i64, p: &MarkParams) -> MResult<Fp> {
        if mid.is_some() {
            self.last_mid_ts = now;
        }
        let book_stale = mid.is_none() && now - self.last_mid_ts > p.stale_secs;

        let raw = if book_stale {
            // Stale book: forget its opinion and fall back to the oracle.
            self.ema_basis = Fp::ZERO;
            index
        } else {
            let basis = match mid {
                Some(m) => m.sub(index)?.mul_down(p.book_weight)?,
                None => Fp::ZERO,
            };
            self.ema_basis = Fp::lerp(self.ema_basis, basis, p.alpha)?;
            let mut est = [Fp::ZERO; 3];
            let mut n = 0;
            est[n] = index.add(self.ema_basis)?;
            n += 1;
            if let Some(m) = mid {
                est[n] = m;
                n += 1;
            }
            if let Some(r) = reference.filter(|r| r.raw() > 0) {
                est[n] = r;
                n += 1;
            }
            median3(&est[..n])?
        };

        // Cap the move against the mark's own EMA.
        let capped = if self.ema_mark.raw() > 0 {
            let d = self.ema_mark.mul_down(p.max_move)?;
            raw.clamp(self.ema_mark.sub(d)?, self.ema_mark.add(d)?)
        } else {
            raw
        };

        // The oracle band always wins.
        let band = conf.mul_down(p.conf_mult)?.max(index.mul_down(p.min_band)?);
        self.mark = capped.clamp(index.sub(band)?, index.add(band)?);
        self.ema_mark = if self.ema_mark.raw() > 0 { Fp::lerp(self.ema_mark, self.mark, p.ema_alpha)? } else { self.mark };
        Ok(self.mark)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: Fp, b: f64) -> bool {
        (a.to_f64() - b).abs() < 1e-9
    }

    #[test]
    fn follows_index_without_book_or_reference() {
        let mut s = MarkState::default();
        let p = MarkParams::default();
        assert_eq!(s.update(Fp::from_int(150), Fp::from_f64(0.1), None, None, 0, &p).unwrap(), Fp::from_int(150));
    }

    #[test]
    fn median_of_three_estimates() {
        assert_eq!(median3(&[Fp::from_int(3), Fp::from_int(1), Fp::from_int(2)]).unwrap(), Fp::from_int(2));
        assert_eq!(median3(&[Fp::from_int(1), Fp::from_int(2)]).unwrap(), Fp::from_f64(1.5));
        assert!(median3(&[]).is_err());
        // Index 100, basis EMA 0.1, mid 101, reference 100.05: the median is the reference.
        let mut s = MarkState::default();
        let p = MarkParams { conf_mult: Fp::from_int(100), ..MarkParams::default() };
        let m = s.update(Fp::from_int(100), Fp::from_f64(0.05), Some(Fp::from_int(101)), Some(Fp::from_f64(100.05)), 0, &p).unwrap();
        assert!(close(m, 100.1), "median of 100.1, 101, 100.05 is 100.1: {}", m.to_f64());
        let mut s = MarkState::default();
        let m = s.update(Fp::from_int(100), Fp::from_f64(0.05), Some(Fp::from_int(101)), Some(Fp::from_f64(99.9)), 0, &p).unwrap();
        assert!(close(m, 100.1));
        let mut s = MarkState::default();
        let m = s.update(Fp::from_int(100), Fp::from_f64(0.05), Some(Fp::from_int(101)), Some(Fp::from_f64(100.5)), 0, &p).unwrap();
        assert!(close(m, 100.5), "reference between basis estimate and mid");
    }

    #[test]
    fn a_wild_mid_stays_inside_the_oracle_band() {
        let mut s = MarkState::default();
        let p = MarkParams::default();
        let idx = Fp::from_int(100);
        let conf = Fp::from_f64(0.05);
        for t in 0..50 {
            s.update(idx, conf, Some(Fp::from_int(130)), None, t, &p).unwrap();
        }
        // Min band 10 bps = 0.1, 3 * conf = 0.15.
        assert_eq!(s.mark, Fp::from_f64(100.15));
    }

    #[test]
    fn moves_are_capped_against_the_mark_ema() {
        let mut s = MarkState::default();
        let p = MarkParams { conf_mult: Fp::from_int(1_000), ..MarkParams::default() };
        let conf = Fp::from_int(1);
        s.update(Fp::from_int(100), conf, None, None, 0, &p).unwrap();
        // The index jumps 10%: the mark moves at most 50 bps from its EMA per update.
        let m = s.update(Fp::from_int(110), conf, None, None, 1, &p).unwrap();
        assert!(close(m, 100.5), "{}", m.to_f64());
        for t in 2..200 {
            s.update(Fp::from_int(110), conf, None, None, t, &p).unwrap();
        }
        assert!(close(s.mark, 110.0), "converges: {}", s.mark.to_f64());
    }

    #[test]
    fn stale_book_falls_back_to_the_oracle() {
        let mut s = MarkState::default();
        let p = MarkParams { conf_mult: Fp::from_int(100), max_move: Fp::ONE, ..MarkParams::default() };
        let idx = Fp::from_int(100);
        let conf = Fp::from_f64(0.05);
        for t in 0..20 {
            s.update(idx, conf, Some(Fp::from_int(102)), None, t, &p).unwrap();
        }
        assert!(s.ema_basis.raw() > 0 && s.mark > idx);
        // The book empties. Inside the window the basis decays; past it the mark is the index.
        s.update(idx, conf, None, None, 19 + p.stale_secs, &p).unwrap();
        assert!(s.mark > idx);
        let m = s.update(idx, conf, None, None, 20 + p.stale_secs, &p).unwrap();
        assert_eq!(m, idx);
        assert_eq!(s.ema_basis, Fp::ZERO);
    }
}
