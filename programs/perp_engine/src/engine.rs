//! Host-testable perp engine rules. The Anchor handlers in `lib.rs` are thin
//! wrappers around these functions.
//!
//! The LP vault is the counterparty to every trade. Fills execute at the
//! settlement price plus a fee. Internal ledger (all in quote, 1e12 fixed point):
//!
//! ```text
//! vault tokens = lp_balance + insurance + trader_collateral   (exactly)
//! ```
//!
//! Realized PnL, fees and funding move value between `trader_collateral` and
//! `lp_balance`; liquidation fees go to the liquidator and the insurance fund;
//! uncollectable losses (bad debt) are covered by insurance first and only
//! then reduce what the LP vault would have collected.

use canary_math::controller::RiskState;
use canary_math::margin::{health, partial_fraction, Health, LiquidationParams, MarketRisk, Position};
use canary_math::{Fp, MResult, MathError};

/// Deviation above which the engine treats the trading feed as diverging.
pub const DIVERGENCE_BPS: u32 = 200;

/// Live prices and risk inputs for one check.
#[derive(Clone, Copy, Debug)]
pub struct PriceCtx {
    pub trading: Fp,
    pub reference: Fp,
    pub deviation_bps: u32,
    pub state: RiskState,
}

impl PriceCtx {
    /// Diverging: the controller is Critical or worse, or the live deviation
    /// is above the alert level.
    pub fn diverging(&self) -> bool {
        self.state >= RiskState::Critical || self.deviation_bps > DIVERGENCE_BPS
    }

    /// Reference failover. While diverging, all fills and liquidations settle
    /// at the independent reference, so a manipulated trading feed cannot be
    /// used to open at a fake price or to liquidate at one.
    pub fn settle_price(&self) -> Fp {
        if self.diverging() {
            self.reference
        } else {
            self.trading
        }
    }

    /// Consecutive unhealthy checks (in distinct slots) required before a
    /// liquidation executes. Normal: immediate.
    pub fn liq_confirmations(&self) -> u8 {
        let base = match self.state {
            RiskState::Normal => 0,
            RiskState::Elevated => 2,
            RiskState::Critical => 4,
            RiskState::Halted => 6,
        };
        base + if self.deviation_bps > DIVERGENCE_BPS { 4 } else { 0 }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct MarketParams {
    pub im_weight: Fp,
    pub mm_weight: Fp,
    pub fee: Fp,
    pub max_leverage: Fp,
    pub margin_mult: Fp,
    pub oi_cap: Fp,
    pub account_cap: Fp,
    pub reduce_only: bool,
    pub cum_funding: Fp,
}

impl MarketParams {
    pub fn risk_at(&self, mark: Fp) -> MarketRisk {
        MarketRisk {
            mark,
            im_weight: self.im_weight,
            mm_weight: self.mm_weight,
            max_leverage: self.max_leverage,
            margin_mult: self.margin_mult,
            cum_funding: self.cum_funding,
        }
    }
}

pub fn account_health(collateral: Fp, pos: &Position, m: &MarketParams, mark: Fp) -> MResult<Health> {
    let r = m.risk_at(mark);
    health(collateral, core::slice::from_ref(pos), |_| Some(r))
}

/// Liquidatable under the settlement price; while diverging, it must also
/// be liquidatable under the trading price (dual-price check), so neither
/// feed alone can trigger a liquidation.
pub fn is_liquidatable(collateral: Fp, pos: &Position, m: &MarketParams, px: &PriceCtx) -> MResult<bool> {
    let at_settle = account_health(collateral, pos, m, px.settle_price())?.is_liquidatable();
    if !px.diverging() {
        return Ok(at_settle);
    }
    let at_trading = account_health(collateral, pos, m, px.trading)?.is_liquidatable();
    let at_ref = account_health(collateral, pos, m, px.reference)?.is_liquidatable();
    Ok(at_trading && at_ref)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TradeResult {
    pub position: Position,
    /// New trader collateral after realized PnL, funding and fee.
    pub collateral: Fp,
    /// Value moved from trader to LP (negative: LP to trader).
    pub to_lp: Fp,
    pub fee: Fp,
    pub price: Fp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TradeReject {
    ReduceOnly,
    OiCap,
    AccountCap,
    Margin,
    Slippage,
}

/// Validate and apply a trade of signed `size` (base). `oi_long`/`oi_short`
/// are the market's current open interest in base.
#[allow(clippy::too_many_arguments)]
pub fn trade(
    collateral: Fp,
    pos: &Position,
    size: Fp,
    limit_price: Fp,
    m: &MarketParams,
    px: &PriceCtx,
    oi_long: Fp,
    oi_short: Fp,
) -> MResult<Result<TradeResult, TradeReject>> {
    if size.is_zero() {
        return Err(MathError::InvalidInput);
    }
    let price = px.settle_price();
    // Slippage: buyers set a max price, sellers a min price.
    if (size.raw() > 0 && price > limit_price) || (size.raw() < 0 && price < limit_price) {
        return Ok(Err(TradeReject::Slippage));
    }
    let mut p = *pos;
    let funding = canary_math::funding::owed(p.base, m.cum_funding, p.last_cum_funding)?;
    p.last_cum_funding = m.cum_funding;
    let realized = p.apply_fill(size, price)?;
    let fee = size.abs()?.mul_up(price)?.mul_up(m.fee)?;
    let to_lp = fee.add(funding)?.sub(realized)?;
    let new_coll = collateral.sub(to_lp)?;

    let increases = p.base.abs()? > pos.base.abs()? || (p.base.is_neg() != pos.base.is_neg() && !p.base.is_zero() && !pos.base.is_zero());
    if increases {
        if m.reduce_only {
            return Ok(Err(TradeReject::ReduceOnly));
        }
        let (mut l, mut s) = (oi_long, oi_short);
        // Remove the old position from OI and add the new one.
        if pos.base.raw() > 0 { l = l.sub(pos.base)?; } else { s = s.add(pos.base)?; }
        if p.base.raw() > 0 { l = l.add(p.base)?; } else { s = s.sub(p.base)?; }
        if l.max(s).mul_up(price)? > m.oi_cap {
            return Ok(Err(TradeReject::OiCap));
        }
        if p.notional(price)? > m.account_cap {
            return Ok(Err(TradeReject::AccountCap));
        }
        let h = account_health(new_coll, &p, m, price)?;
        if h.free_collateral()?.is_neg() {
            return Ok(Err(TradeReject::Margin));
        }
    } else {
        // Reducing risk is always allowed, as long as the account is not
        // left with negative collateral that it could walk away from.
        let h = account_health(new_coll, &p, m, price)?;
        if h.equity.is_neg() && !p.base.is_zero() {
            return Ok(Err(TradeReject::Margin));
        }
    }
    Ok(Ok(TradeResult { position: p, collateral: new_coll, to_lp, fee, price }))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LiquidationResult {
    pub position: Position,
    /// Trader collateral after the liquidation (never negative).
    pub collateral: Fp,
    /// Value moved from the trader to the LP vault (realized PnL, funding).
    pub to_lp: Fp,
    pub to_liquidator: Fp,
    pub to_insurance: Fp,
    /// Loss the trader could not pay, to be absorbed by insurance then LP.
    pub bad_debt: Fp,
    pub fraction: Fp,
    pub price: Fp,
}

/// Close the fraction of the position needed to restore `target_ratio`.
pub fn liquidate(collateral: Fp, pos: &Position, m: &MarketParams, px: &PriceCtx, lp: &LiquidationParams) -> MResult<LiquidationResult> {
    let price = px.settle_price();
    let h = account_health(collateral, pos, m, price)?;
    let r = m.risk_at(price);
    let n = pos.notional(price)?;
    let mm = n.mul_up(r.effective_mm()?)?;
    let f = if h.has_bad_debt() { Fp::ONE } else { partial_fraction(&h, n, mm, lp)? };
    let f = if f.is_zero() { Fp::ONE } else { f };
    let close = pos.base.mul_down(f)?.neg()?;
    let close = if f == Fp::ONE { pos.base.neg()? } else { close };

    let mut p = *pos;
    let funding = canary_math::funding::owed(p.base, m.cum_funding, p.last_cum_funding)?;
    p.last_cum_funding = m.cum_funding;
    let realized = p.apply_fill(close, price)?;
    let closed_notional = close.abs()?.mul_up(price)?;
    let (liq, ins) = canary_math::margin::liquidation_fee_split(closed_notional, lp)?;

    // Pay in order: PnL and funding to LP, then insurance, then liquidator.
    let mut c = collateral.add(realized)?.sub(funding)?;
    let to_lp = realized.neg()?.add(funding)?;
    let mut bad_debt = Fp::ZERO;
    if c.is_neg() {
        bad_debt = c.neg()?;
        c = Fp::ZERO;
    }
    let to_ins = ins.min(c);
    c = c.sub(to_ins)?;
    let to_liq = liq.min(c);
    c = c.sub(to_liq)?;
    Ok(LiquidationResult {
        position: p,
        collateral: c,
        to_lp,
        to_liquidator: to_liq,
        to_insurance: to_ins,
        bad_debt,
        fraction: f,
        price,
    })
}

/// Skew-based mark for funding: `index * (1 + skew / skew_scale)`, so the
/// crowded side pays the other (here: the LP vault, which holds the skew).
pub fn skew_mark(index: Fp, oi_long: Fp, oi_short: Fp, skew_scale: Fp) -> MResult<Fp> {
    let skew = oi_long.sub(oi_short)?;
    index.mul_down(Fp::ONE.add(skew.div_down(skew_scale)?)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params() -> MarketParams {
        MarketParams {
            im_weight: Fp::from_f64(0.05),
            mm_weight: Fp::from_f64(0.03),
            fee: Fp::from_bps(5),
            max_leverage: Fp::from_int(20),
            margin_mult: Fp::ONE,
            oi_cap: Fp::from_int(60_000_000),
            account_cap: Fp::from_int(30_000_000),
            reduce_only: false,
            cum_funding: Fp::ZERO,
        }
    }

    fn px(trading: f64, reference: f64, state: RiskState) -> PriceCtx {
        let dev = ((trading - reference).abs() / reference * 10_000.0) as u32;
        PriceCtx { trading: Fp::from_f64(trading), reference: Fp::from_f64(reference), deviation_bps: dev, state }
    }

    fn open(coll: i64, size: f64, at: &PriceCtx) -> (Fp, Position) {
        let limit = if size > 0.0 { Fp::from_int(1_000_000) } else { Fp::ZERO };
        let r = trade(Fp::from_int(coll), &Position::default(), Fp::from_f64(size), limit, &params(), at, Fp::ZERO, Fp::ZERO)
            .unwrap()
            .unwrap();
        (r.collateral, r.position)
    }

    #[test]
    fn failover_to_reference_when_diverging() {
        let calm = px(100.0, 100.5, RiskState::Normal);
        assert_eq!(calm.settle_price(), Fp::from_f64(100.0));
        let pumped = px(128.0, 100.0, RiskState::Normal);
        assert!(pumped.diverging());
        assert_eq!(pumped.settle_price(), Fp::from_f64(100.0));
        let critical = px(100.0, 100.1, RiskState::Critical);
        assert_eq!(critical.settle_price(), Fp::from_f64(100.1));
        assert_eq!(px(100.0, 100.0, RiskState::Halted).liq_confirmations(), 6);
        assert_eq!(pumped.liq_confirmations(), 4);
    }

    #[test]
    fn leverage_and_caps_enforced() {
        let at = px(100.0, 100.0, RiskState::Normal);
        let m = params();
        // 20x: 1,000 collateral supports ~ 20,000 notional.
        let ok = trade(Fp::from_int(1_000), &Position::default(), Fp::from_int(190), Fp::from_int(101), &m, &at, Fp::ZERO, Fp::ZERO).unwrap();
        assert!(ok.is_ok());
        let too_big = trade(Fp::from_int(1_000), &Position::default(), Fp::from_int(210), Fp::from_int(101), &m, &at, Fp::ZERO, Fp::ZERO).unwrap();
        assert_eq!(too_big, Err(TradeReject::Margin));
        let mut ro = m;
        ro.reduce_only = true;
        let r = trade(Fp::from_int(1_000), &Position::default(), Fp::from_int(1), Fp::from_int(101), &ro, &at, Fp::ZERO, Fp::ZERO).unwrap();
        assert_eq!(r, Err(TradeReject::ReduceOnly));
        let slip = trade(Fp::from_int(1_000), &Position::default(), Fp::from_int(1), Fp::from_int(99), &m, &at, Fp::ZERO, Fp::ZERO).unwrap();
        assert_eq!(slip, Err(TradeReject::Slippage));
        let oi = trade(Fp::from_int(1_000), &Position::default(), Fp::from_int(1), Fp::from_int(101), &m, &at, Fp::from_int(600_000), Fp::ZERO).unwrap();
        assert_eq!(oi, Err(TradeReject::OiCap));
    }

    #[test]
    fn pumped_feed_cannot_liquidate_a_short() {
        // Short at 100, the trading feed is pumped to 128 while the reference stays at 100.
        let (c, p) = open(1_000, -150.0, &px(100.0, 100.0, RiskState::Normal));
        let m = params();
        let pumped = px(128.0, 100.0, RiskState::Normal);
        assert!(account_health(c, &p, &m, pumped.trading).unwrap().is_liquidatable(), "naive engine would liquidate");
        assert!(!is_liquidatable(c, &p, &m, &pumped).unwrap(), "dual-price check refuses");
        // A real move (both feeds agree) does liquidate.
        let real = px(106.0, 106.0, RiskState::Normal);
        assert!(is_liquidatable(c, &p, &m, &real).unwrap());
    }

    #[test]
    fn liquidation_conserves_value() {
        let (c, p) = open(1_000, 180.0, &px(100.0, 100.0, RiskState::Normal));
        let m = params();
        for drop in [96.5, 95.0, 90.0] {
            let at = px(drop, drop, RiskState::Normal);
            if !is_liquidatable(c, &p, &m, &at).unwrap() {
                continue;
            }
            let r = liquidate(c, &p, &m, &at, &LiquidationParams::default()).unwrap();
            // collateral_before = collateral_after + to_lp + to_liq + to_ins - bad_debt
            let rhs = r.collateral.add(r.to_lp).unwrap().add(r.to_liquidator).unwrap().add(r.to_insurance).unwrap().sub(r.bad_debt).unwrap();
            assert!((rhs.raw() - c.raw()).abs() <= 2, "value conserved at {drop}");
            assert!(!r.collateral.is_neg());
            if drop == 90.0 {
                assert!(r.bad_debt.raw() > 0);
                assert_eq!(r.fraction, Fp::ONE);
            }
        }
    }

    #[test]
    fn skew_mark_direction() {
        let idx = Fp::from_int(100);
        assert!(skew_mark(idx, Fp::from_int(10), Fp::ZERO, Fp::from_int(1_000)).unwrap() > idx);
        assert!(skew_mark(idx, Fp::ZERO, Fp::from_int(10), Fp::from_int(1_000)).unwrap() < idx);
    }
}
