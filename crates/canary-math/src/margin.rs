//! Portfolio (cross) margin, health, liquidation sizing and ADL ranking.
//!
//! One margin account holds collateral and positions across every market.
//! Each market contributes `notional * weight * multiplier` to initial and
//! maintenance margin, where the weight is the larger of the market's base
//! weight and `1 / max_leverage`, and both the multiplier and max leverage come
//! live from the risk controller. Positions are netted within a market, so a
//! long and a short in the same market offset fully.

use crate::{Fp, MResult, MathError};

/// Per-market risk inputs at the time of a check.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct MarketRisk {
    pub mark: Fp,
    /// Base initial margin weight (e.g. 0.05 = 20x).
    pub im_weight: Fp,
    /// Base maintenance margin weight (e.g. 0.03).
    pub mm_weight: Fp,
    /// Live cap from the risk controller.
    pub max_leverage: Fp,
    /// Live multiplier (>= 1) from the risk controller.
    pub margin_mult: Fp,
    /// Cumulative funding index of the market.
    pub cum_funding: Fp,
}

impl MarketRisk {
    pub fn effective_im(&self) -> MResult<Fp> {
        let lev_floor = if self.max_leverage.raw() > 0 { Fp::ONE.div_up(self.max_leverage)? } else { Fp::ONE };
        self.im_weight.max(lev_floor).mul_up(self.margin_mult.max(Fp::ONE))
    }

    pub fn effective_mm(&self) -> MResult<Fp> {
        // Maintenance tightens with the multiplier only. A leverage cut raises
        // the initial requirement for new risk but does not instantly push
        // existing accounts under maintenance (no whipsaw liquidations).
        Ok(self.mm_weight.mul_up(self.margin_mult.max(Fp::ONE))?.min(self.effective_im()?))
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Position {
    pub market: u16,
    /// Signed base size: positive long, negative short.
    pub base: Fp,
    /// Signed quote cost basis: base * average entry price.
    pub quote: Fp,
    /// Funding index at last settlement.
    pub last_cum_funding: Fp,
}

impl Position {
    pub fn upnl(&self, mark: Fp) -> MResult<Fp> {
        self.base.mul_down(mark)?.sub(self.quote)
    }

    pub fn notional(&self, mark: Fp) -> MResult<Fp> {
        self.base.abs()?.mul_up(mark)
    }

    pub fn entry_price(&self) -> MResult<Fp> {
        if self.base.is_zero() {
            return Ok(Fp::ZERO);
        }
        self.quote.div_down(self.base)
    }

    /// Apply a fill of signed `size` at `price`. Returns realized PnL.
    pub fn apply_fill(&mut self, size: Fp, price: Fp) -> MResult<Fp> {
        if size.is_zero() {
            return Ok(Fp::ZERO);
        }
        let same_dir = self.base.is_zero() || (self.base.is_neg() == size.is_neg());
        if same_dir {
            self.base = self.base.add(size)?;
            self.quote = self.quote.add(size.mul_up(price)?)?;
            return Ok(Fp::ZERO);
        }
        // Reducing, closing or flipping.
        let closing = size.cmp_abs(self.base) != core::cmp::Ordering::Greater;
        let closed = if closing { size } else { self.base.neg()? };
        // Fraction of the existing basis released.
        let basis_released = self.quote.mul_down(closed.neg()?.div_down(self.base)?)?;
        // Realized = closed_base_value_at_price - basis, closed is opposite sign.
        let realized = closed.neg()?.mul_down(price)?.sub(basis_released)?;
        self.base = self.base.add(closed)?;
        self.quote = self.quote.sub(basis_released)?;
        if self.base.is_zero() {
            self.quote = Fp::ZERO;
        }
        let rest = size.sub(closed)?;
        if !rest.is_zero() {
            self.base = rest;
            self.quote = rest.mul_up(price)?;
        }
        Ok(realized)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Health {
    pub equity: Fp,
    pub initial: Fp,
    pub maintenance: Fp,
    pub notional: Fp,
}

impl Health {
    pub fn free_collateral(&self) -> MResult<Fp> {
        self.equity.sub(self.initial)
    }

    pub fn is_liquidatable(&self) -> bool {
        self.equity < self.maintenance && !self.maintenance.is_zero()
    }

    pub fn has_bad_debt(&self) -> bool {
        self.equity.is_neg()
    }

    /// equity / maintenance, or MAX if no maintenance requirement.
    pub fn margin_ratio(&self) -> MResult<Fp> {
        if self.maintenance.is_zero() {
            return Ok(Fp::MAX);
        }
        self.equity.div_down(self.maintenance)
    }

    pub fn leverage(&self) -> MResult<Fp> {
        if self.equity.raw() <= 0 {
            return Ok(Fp::MAX);
        }
        self.notional.div_up(self.equity)
    }
}

/// Compute account health across markets. `risk(market)` supplies live inputs.
pub fn health<F>(collateral: Fp, positions: &[Position], risk: F) -> MResult<Health>
where
    F: Fn(u16) -> Option<MarketRisk>,
{
    let mut h = Health { equity: collateral, ..Default::default() };
    for p in positions.iter().filter(|p| !p.base.is_zero()) {
        let r = risk(p.market).ok_or(MathError::InvalidInput)?;
        let n = p.notional(r.mark)?;
        let funding = crate::funding::owed(p.base, r.cum_funding, p.last_cum_funding)?;
        h.equity = h.equity.add(p.upnl(r.mark)?)?.sub(funding)?;
        h.initial = h.initial.add(n.mul_up(r.effective_im()?)?)?;
        h.maintenance = h.maintenance.add(n.mul_up(r.effective_mm()?)?)?;
        h.notional = h.notional.add(n)?;
    }
    Ok(h)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct LiquidationParams {
    /// After a partial liquidation, equity / maintenance must reach this.
    pub target_ratio: Fp,
    /// Fee charged on liquidated notional (to liquidator and insurance).
    pub liq_fee: Fp,
    /// Share of the fee paid to the liquidator.
    pub liquidator_share: Fp,
    /// Absolute cap on the liquidator's reward per liquidation.
    pub liquidator_cap: Fp,
    /// Positions smaller than this notional are closed fully.
    pub min_partial_notional: Fp,
}

impl Default for LiquidationParams {
    fn default() -> Self {
        LiquidationParams {
            target_ratio: Fp::from_f64(1.25),
            liq_fee: Fp::from_bps(100),
            liquidator_share: Fp::HALF,
            liquidator_cap: Fp::from_int(5_000),
            min_partial_notional: Fp::from_int(100),
        }
    }
}

/// Fraction of a position to close so the account returns to `target_ratio`.
///
/// Closing a fraction `f` of a position with notional `n` and maintenance
/// contribution `m` lowers equity by `f * n * fee` and maintenance by `f * m`:
/// solve `E - f n fee >= target (MM - f m)` for the smallest `f`.
pub fn partial_fraction(h: &Health, n: Fp, m: Fp, p: &LiquidationParams) -> MResult<Fp> {
    if !h.is_liquidatable() {
        return Ok(Fp::ZERO);
    }
    if n < p.min_partial_notional {
        return Ok(Fp::ONE);
    }
    let need = p.target_ratio.mul_up(h.maintenance)?.sub(h.equity)?;
    let per_unit = p.target_ratio.mul_down(m)?.sub(n.mul_up(p.liq_fee)?)?;
    if per_unit.raw() <= 0 {
        return Ok(Fp::ONE);
    }
    Ok(need.div_up(per_unit)?.clamp(Fp::ZERO, Fp::ONE))
}

/// Split the liquidation fee on `notional` into (liquidator, insurance).
pub fn liquidation_fee_split(notional: Fp, p: &LiquidationParams) -> MResult<(Fp, Fp)> {
    let fee = notional.mul_down(p.liq_fee)?;
    let to_liq = fee.mul_down(p.liquidator_share)?.min(p.liquidator_cap);
    Ok((to_liq, fee.sub(to_liq)?))
}

/// Auto-deleveraging rank: profitable, high-leverage positions go first.
/// score = (upnl / basis) * leverage, zero for losing positions.
pub fn adl_score(pos: &Position, mark: Fp, account_equity: Fp) -> MResult<Fp> {
    let upnl = pos.upnl(mark)?;
    if upnl.raw() <= 0 || account_equity.raw() <= 0 || pos.quote.is_zero() {
        return Ok(Fp::ZERO);
    }
    let pnl_pct = upnl.div_down(pos.quote.abs()?)?;
    let lev = pos.notional(mark)?.div_down(account_equity)?;
    pnl_pct.mul_down(lev)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn risk(mark: f64) -> MarketRisk {
        MarketRisk {
            mark: Fp::from_f64(mark),
            im_weight: Fp::from_f64(0.05),
            mm_weight: Fp::from_f64(0.03),
            max_leverage: Fp::from_int(20),
            margin_mult: Fp::ONE,
            cum_funding: Fp::ZERO,
        }
    }

    #[test]
    fn fills_track_basis_and_realize() {
        let mut p = Position::default();
        p.apply_fill(Fp::from_int(10), Fp::from_int(100)).unwrap();
        p.apply_fill(Fp::from_int(10), Fp::from_int(110)).unwrap();
        assert_eq!(p.entry_price().unwrap(), Fp::from_int(105));
        let r = p.apply_fill(Fp::from_int(-5), Fp::from_int(120)).unwrap();
        assert_eq!(r, Fp::from_int(75));
        assert_eq!(p.base, Fp::from_int(15));
        assert_eq!(p.entry_price().unwrap(), Fp::from_int(105));
        // Flip through zero.
        let r = p.apply_fill(Fp::from_int(-20), Fp::from_int(100)).unwrap();
        assert_eq!(r, Fp::from_int(-75));
        assert_eq!(p.base, Fp::from_int(-5));
        assert_eq!(p.entry_price().unwrap(), Fp::from_int(100));
    }

    #[test]
    fn ten_x_long_health() {
        let pos = [Position { market: 0, base: Fp::from_int(10), quote: Fp::from_int(1_000), last_cum_funding: Fp::ZERO }];
        let h = health(Fp::from_int(100), &pos, |_| Some(risk(100.0))).unwrap();
        assert_eq!(h.equity, Fp::from_int(100));
        assert_eq!(h.initial, Fp::from_int(50));
        assert_eq!(h.maintenance, Fp::from_int(30));
        assert_eq!(h.leverage().unwrap(), Fp::from_int(10));
        // A 7.5% drop wipes 75 of equity: 25 < 27.75 maintenance.
        let h2 = health(Fp::from_int(100), &pos, |_| Some(risk(92.5))).unwrap();
        assert!(h2.is_liquidatable());
        let f = partial_fraction(&h2, Fp::from_int(925), Fp::from_f64(27.75), &LiquidationParams::default()).unwrap();
        assert!(f > Fp::ZERO && f < Fp::ONE);
        // Check the post-liquidation ratio reaches target.
        let p = LiquidationParams::default();
        let eq = h2.equity.sub(f.mul_up(Fp::from_int(925)).unwrap().mul_up(p.liq_fee).unwrap()).unwrap();
        let mm = h2.maintenance.sub(f.mul_down(Fp::from_f64(27.75)).unwrap()).unwrap();
        assert!(eq.div_down(mm).unwrap() >= Fp::from_f64(1.2499));
    }

    #[test]
    fn controller_tightening_raises_requirements() {
        let pos = [Position { market: 0, base: Fp::from_int(10), quote: Fp::from_int(1_000), last_cum_funding: Fp::ZERO }];
        let mut r = risk(100.0);
        r.max_leverage = Fp::from_int(5);
        r.margin_mult = Fp::from_f64(1.5);
        let h = health(Fp::from_int(100), &pos, |_| Some(r)).unwrap();
        assert_eq!(h.initial, Fp::from_int(300));
        assert!(h.maintenance > Fp::from_int(30) && h.maintenance <= h.initial);
    }

    #[test]
    fn funding_reduces_equity() {
        let pos = [Position { market: 0, base: Fp::from_int(10), quote: Fp::from_int(1_000), last_cum_funding: Fp::ZERO }];
        let mut r = risk(100.0);
        r.cum_funding = Fp::from_f64(0.5);
        let h = health(Fp::from_int(100), &pos, |_| Some(r)).unwrap();
        assert_eq!(h.equity, Fp::from_int(95));
    }

    #[test]
    fn fee_split_caps_liquidator() {
        let p = LiquidationParams { liquidator_cap: Fp::from_int(10), ..Default::default() };
        let (a, b) = liquidation_fee_split(Fp::from_int(10_000), &p).unwrap();
        assert_eq!(a, Fp::from_int(10));
        assert_eq!(b, Fp::from_int(90));
    }

    #[test]
    fn adl_prefers_profit_and_leverage() {
        let winner = Position { market: 0, base: Fp::from_int(10), quote: Fp::from_int(1_000), last_cum_funding: Fp::ZERO };
        let loser = Position { market: 0, base: Fp::from_int(-10), quote: Fp::from_int(-1_000), last_cum_funding: Fp::ZERO };
        let m = Fp::from_int(120);
        assert!(adl_score(&winner, m, Fp::from_int(100)).unwrap() > adl_score(&winner, m, Fp::from_int(1_000)).unwrap());
        assert_eq!(adl_score(&loser, m, Fp::from_int(100)).unwrap(), Fp::ZERO);
    }
}
