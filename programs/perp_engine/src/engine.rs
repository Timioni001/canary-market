//! Host-testable perp engine rules: prices and failover, portfolio margin,
//! fills, liquidation sizing and settlement of losses. The Anchor handlers in
//! `lib.rs` are thin wrappers around these functions.

use canary_math::controller::RiskState;
use canary_math::margin::{self, Health, LiquidationParams, MarketRisk, Position};
use canary_math::{Fp, MResult, MathError};

/// Deviation above which the engine treats the trading feed as diverging.
pub const DIVERGENCE_BPS: u32 = 200;
/// Positions one margin account can hold (one per market).
pub const MAX_SLOTS: usize = 8;

/// Live prices of one market.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PriceCtx {
    pub trading: Fp,
    pub reference: Fp,
    pub deviation_bps: u32,
    pub state: RiskState,
    /// Book-blended mark (see `canary_math::mark`), anchored on `index()`.
    pub mark: Fp,
}

impl PriceCtx {
    /// Diverging: the controller is Critical or worse, or the live deviation
    /// is above the alert level.
    pub fn diverging(&self) -> bool {
        self.state >= RiskState::Critical || self.deviation_bps > DIVERGENCE_BPS
    }

    /// Oracle index. Reference failover: while diverging, the index (and so
    /// the mark, the order price band, liquidation and takeover prices) is
    /// the independent reference, never the protected feed.
    pub fn index(&self) -> Fp {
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

/// Static and live risk inputs of one market.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MarketView {
    pub index: u16,
    pub px: PriceCtx,
    pub im_weight: Fp,
    pub mm_weight: Fp,
    pub max_leverage: Fp,
    pub margin_mult: Fp,
    pub oi_cap: Fp,
    pub account_cap: Fp,
    pub reduce_only: bool,
    pub cum_funding: Fp,
}

impl MarketView {
    fn risk(&self, price: Fp) -> MarketRisk {
        MarketRisk {
            mark: price,
            im_weight: self.im_weight,
            mm_weight: self.mm_weight,
            max_leverage: self.max_leverage,
            margin_mult: self.margin_mult,
            cum_funding: self.cum_funding,
        }
    }
}

/// One position slot of a margin account. Sizes in base (Fp).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Slot {
    pub market: u16,
    pub active: bool,
    pub pos: Position,
    pub open_bids: Fp,
    pub open_asks: Fp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PriceKind {
    Mark,
    Trading,
    Reference,
}

fn price_of(v: &MarketView, k: PriceKind) -> Fp {
    match k {
        PriceKind::Mark => v.px.mark,
        PriceKind::Trading => v.px.trading,
        PriceKind::Reference => v.px.reference,
    }
}

fn view<'a>(views: &'a [MarketView], market: u16) -> MResult<&'a MarketView> {
    views.iter().find(|v| v.index == market).ok_or(MathError::InvalidInput)
}

/// Maintenance health of the whole account at the chosen price.
pub fn health(collateral: Fp, slots: &[Slot], views: &[MarketView], k: PriceKind) -> MResult<Health> {
    let mut positions = [Position::default(); MAX_SLOTS];
    let mut n = 0;
    for s in slots.iter().filter(|s| s.active) {
        positions[n] = s.pos;
        positions[n].market = s.market;
        n += 1;
    }
    margin::health(collateral, &positions[..n], |m| view(views, m).ok().map(|v| v.risk(price_of(v, k))))
}

/// Initial-margin check including resting orders at their worst case:
/// every open bid fills, or every open ask fills, whichever is larger.
pub fn initial_ok(collateral: Fp, slots: &[Slot], views: &[MarketView]) -> MResult<bool> {
    let h = health(collateral, slots, views, PriceKind::Mark)?;
    let mut initial = Fp::ZERO;
    for s in slots.iter().filter(|s| s.active) {
        let v = view(views, s.market)?;
        let long = s.pos.base.add(s.open_bids)?.abs()?;
        let short = s.pos.base.sub(s.open_asks)?.abs()?;
        let worst = long.max(short);
        initial = initial.add(worst.mul_up(v.px.mark)?.mul_up(v.risk(v.px.mark).effective_im()?)?)?;
    }
    Ok(h.equity >= initial)
}

/// Liquidatable at the mark and, always, at the independent reference: a
/// position that is healthy at the reference is never liquidated, whatever
/// the trading feed prints. While any held market is diverging the account
/// must also be liquidatable at the trading price (dual-price check).
pub fn is_liquidatable(collateral: Fp, slots: &[Slot], views: &[MarketView]) -> MResult<bool> {
    if !health(collateral, slots, views, PriceKind::Mark)?.is_liquidatable() {
        return Ok(false);
    }
    if !health(collateral, slots, views, PriceKind::Reference)?.is_liquidatable() {
        return Ok(false);
    }
    let diverging = slots.iter().filter(|s| s.active).any(|s| view(views, s.market).map(|v| v.px.diverging()).unwrap_or(true));
    if !diverging {
        return Ok(true);
    }
    health(collateral, slots, views, PriceKind::Trading).map(|h| h.is_liquidatable())
}

/// Required confirmations: the strictest over the account's markets.
pub fn liq_confirmations(slots: &[Slot], views: &[MarketView]) -> u8 {
    slots
        .iter()
        .filter(|s| s.active)
        .filter_map(|s| view(views, s.market).ok())
        .map(|v| v.px.liq_confirmations())
        .max()
        .unwrap_or(0)
}

/// Settle funding on a position, then apply a fill of signed `size` at
/// `price`. Returns the change to collateral (realized PnL minus funding).
pub fn fill(pos: &mut Position, size: Fp, price: Fp, cum_funding: Fp) -> MResult<Fp> {
    let funding = canary_math::funding::owed(pos.base, cum_funding, pos.last_cum_funding)?;
    pos.last_cum_funding = cum_funding;
    let realized = pos.apply_fill(size, price)?;
    realized.sub(funding)
}

/// Does going from `old` to `new` base increase exposure?
pub fn increases(old: Fp, new: Fp) -> bool {
    new.raw().unsigned_abs() > old.raw().unsigned_abs() || (old.raw() != 0 && new.raw() != 0 && (old.raw() > 0) != (new.raw() > 0))
}

/// Risk-hook checks for an exposure-increasing change in one market.
/// `oi_after` is a conservative bound on the market's OI after the trade.
pub fn check_limits(v: &MarketView, new_base_worst: Fp, oi_after: Fp) -> Result<(), LimitReject> {
    if v.reduce_only {
        return Err(LimitReject::ReduceOnly);
    }
    let price = v.px.mark;
    if oi_after.mul_up(price).map_err(|_| LimitReject::OiCap)? > v.oi_cap {
        return Err(LimitReject::OiCap);
    }
    if new_base_worst.abs().and_then(|b| b.mul_up(price)).map_err(|_| LimitReject::AccountCap)? > v.account_cap {
        return Err(LimitReject::AccountCap);
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LimitReject {
    ReduceOnly,
    OiCap,
    AccountCap,
}

/// Order prices must sit within `band_bps` of the oracle index (reference
/// while diverging), so a manipulated feed or a thin book cannot print fills
/// far from fair value.
pub fn within_band(price: Fp, px: &PriceCtx, band_bps: u32) -> MResult<bool> {
    let idx = px.index();
    let band = idx.mul_up(Fp::from_bps(band_bps as i64))?;
    Ok(price >= idx.sub(band)? && price <= idx.add(band)?)
}

/// Base to close in `market` so the account returns to the target ratio.
pub fn liquidation_size(collateral: Fp, slots: &[Slot], views: &[MarketView], market: u16, lp: &LiquidationParams) -> MResult<Fp> {
    let h = health(collateral, slots, views, PriceKind::Mark)?;
    let s = slots.iter().find(|s| s.active && s.market == market).ok_or(MathError::InvalidInput)?;
    let v = view(views, market)?;
    let n = s.pos.notional(v.px.mark)?;
    let mm = n.mul_up(v.risk(v.px.mark).effective_mm()?)?;
    let f = if h.has_bad_debt() { Fp::ONE } else { margin::partial_fraction(&h, n, mm, lp)? };
    let f = if f.is_zero() { Fp::ONE } else { f };
    if f == Fp::ONE {
        return Ok(s.pos.base.abs()?);
    }
    s.pos.base.abs()?.mul_up(f).map(|x| x.min(s.pos.base.abs().unwrap_or(x)))
}

/// Takeover price for a liquidator assuming `size` of the target's
/// position: the index moved against the target by the liquidation fee, so
/// the liquidator's incentive equals the fee and is capped with it.
pub fn takeover_price(px: &PriceCtx, target_base_sign: i128, lp: &LiquidationParams, size: Fp) -> MResult<Fp> {
    let idx = px.index();
    let notional = size.mul_up(idx)?;
    let (to_liq, _) = margin::liquidation_fee_split(notional, lp)?;
    let per_unit = if size.raw() > 0 { to_liq.div_down(size)? } else { Fp::ZERO };
    if target_base_sign > 0 {
        idx.sub(per_unit) // liquidator buys the long cheaper
    } else {
        idx.add(per_unit) // liquidator sells the short dearer
    }
}

/// Bad-debt waterfall for an account with no positions left. Returns
/// (insurance used, remaining deficit for auto-deleveraging).
pub fn absorb(collateral: Fp, insurance: &mut Fp) -> MResult<(Fp, Fp)> {
    if !collateral.is_neg() {
        return Ok((Fp::ZERO, Fp::ZERO));
    }
    let deficit = collateral.neg()?;
    let before = *insurance;
    let rest = canary_math::solvency::absorb_with_insurance(insurance, deficit)?;
    Ok((before.sub(*insurance)?, rest))
}

// ----- Desert Mode -----

/// Desert Mode may start once no keeper crank has landed for `after` slots.
pub fn desert_due(now_slot: u64, last_crank_slot: u64, after: u64) -> bool {
    after > 0 && now_slot.saturating_sub(last_crank_slot) > after
}

/// Close a slot at the market's settlement price, settling funding to the
/// market's final index. Resting orders are dropped (the book is frozen).
/// Returns the change to collateral.
pub fn desert_close(slot: &mut Slot, settle: Fp, cum_funding: Fp) -> MResult<Fp> {
    let size = slot.pos.base.neg()?;
    let d = fill(&mut slot.pos, size, settle, cum_funding)?;
    slot.open_bids = Fp::ZERO;
    slot.open_asks = Fp::ZERO;
    Ok(d)
}

// ----- Liquidation receipts -----

/// Equity over maintenance requirement, in bps (below 10 000 is
/// liquidatable). `u64::MAX` with no requirement.
pub fn margin_ratio_bps(h: &Health) -> u64 {
    if h.maintenance.raw() <= 0 {
        return u64::MAX;
    }
    if h.equity.raw() <= 0 {
        return 0;
    }
    let r = h.equity.raw() / (h.maintenance.raw() / 10_000).max(1);
    r.clamp(0, u64::MAX as i128) as u64
}

// ----- Bonded markets -----

/// Bond required to list a market: the base bond scaled up by the market's
/// own canary odds. `odds_bps` is the probability (bps) that the feed drifts
/// past the smallest canary threshold at the longest horizon; `mult_bps` is
/// how many extra base bonds a certain failure would cost (10 000 = one).
pub fn required_bond(base_bond: u64, odds_bps: u16, mult_bps: u32) -> u64 {
    let extra = base_bond as u128 * odds_bps.min(10_000) as u128 * mult_bps as u128 / 100_000_000;
    (base_bond as u128 + extra).min(u64::MAX as u128) as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn px(trading: f64, reference: f64, state: RiskState) -> PriceCtx {
        let dev = ((trading - reference).abs() / reference * 10_000.0) as u32;
        let mut p = PriceCtx { trading: Fp::from_f64(trading), reference: Fp::from_f64(reference), deviation_bps: dev, state, mark: Fp::ZERO };
        p.mark = p.index();
        p
    }

    pub fn view_at(index: u16, p: PriceCtx) -> MarketView {
        MarketView {
            index,
            px: p,
            im_weight: Fp::from_f64(0.05),
            mm_weight: Fp::from_f64(0.03),
            max_leverage: Fp::from_int(20),
            margin_mult: Fp::ONE,
            oi_cap: Fp::from_int(60_000_000),
            account_cap: Fp::from_int(30_000_000),
            reduce_only: false,
            cum_funding: Fp::ZERO,
        }
    }

    fn slot(market: u16, base: f64, entry: f64) -> Slot {
        let mut pos = Position::default();
        pos.apply_fill(Fp::from_f64(base), Fp::from_f64(entry)).unwrap();
        Slot { market, active: true, pos, ..Default::default() }
    }

    #[test]
    fn failover_to_reference_when_diverging() {
        let calm = px(100.0, 100.5, RiskState::Normal);
        assert_eq!(calm.index(), Fp::from_f64(100.0));
        let pumped = px(128.0, 100.0, RiskState::Normal);
        assert!(pumped.diverging());
        assert_eq!(pumped.index(), Fp::from_f64(100.0));
        assert_eq!(px(100.0, 100.1, RiskState::Critical).index(), Fp::from_f64(100.1));
        assert_eq!(px(100.0, 100.0, RiskState::Halted).liq_confirmations(), 6);
        assert_eq!(pumped.liq_confirmations(), 4);
        assert!(!within_band(Fp::from_int(120), &pumped, 500).unwrap(), "orders near the fake price are refused");
        assert!(within_band(Fp::from_int(103), &pumped, 500).unwrap());
    }

    #[test]
    fn portfolio_margin_nets_across_markets() {
        let v = [view_at(0, px(100.0, 100.0, RiskState::Normal)), view_at(1, px(50.0, 50.0, RiskState::Normal))];
        let slots = [slot(0, 10.0, 100.0), slot(1, -20.0, 50.0)];
        let h = health(Fp::from_int(200), &slots, &v, PriceKind::Mark).unwrap();
        // notional 1000 + 1000, mm 3% each = 60
        assert_eq!(h.maintenance, Fp::from_int(60));
        assert!(initial_ok(Fp::from_int(200), &slots, &v).unwrap());
        assert!(!initial_ok(Fp::from_int(99), &slots, &v).unwrap());
        // Open orders count toward initial margin.
        let mut with_orders = slots;
        with_orders[0].open_bids = Fp::from_int(30);
        assert!(!initial_ok(Fp::from_int(200), &with_orders, &v).unwrap());
    }

    #[test]
    fn pumped_feed_cannot_liquidate_a_short() {
        let calm = [view_at(0, px(100.0, 100.0, RiskState::Normal))];
        let slots = [slot(0, -150.0, 100.0)];
        let c = Fp::from_int(1_000);
        assert!(!is_liquidatable(c, &slots, &calm).unwrap());
        // Trading feed pumped to 128, reference stays at 100. A naive engine
        // marking at the trading feed would liquidate.
        let pumped = px(128.0, 100.0, RiskState::Normal);
        assert!(health(c, &slots, &[view_at(0, pumped)], PriceKind::Trading).unwrap().is_liquidatable());
        assert!(!is_liquidatable(c, &slots, &[view_at(0, pumped)]).unwrap());
        // A real move (both feeds agree) does liquidate.
        assert!(is_liquidatable(c, &slots, &[view_at(0, px(106.0, 106.0, RiskState::Normal))]).unwrap());
    }

    #[test]
    fn small_drift_below_alert_cannot_liquidate_when_healthy_at_reference() {
        // 1.5% drift: below the divergence alert, so the mark follows the
        // trading feed. Pick collateral so the short is underwater at the
        // trading price but healthy at the reference.
        let p = px(101.5, 100.0, RiskState::Normal);
        assert!(!p.diverging());
        let slots = [slot(0, -150.0, 100.0)];
        let v = [view_at(0, p)];
        let c = (1..2_000)
            .map(Fp::from_int)
            .find(|c| health(*c, &slots, &v, PriceKind::Trading).unwrap().is_liquidatable() && !health(*c, &slots, &v, PriceKind::Reference).unwrap().is_liquidatable())
            .expect("a collateral level that separates the two prices");
        assert!(!is_liquidatable(c, &slots, &v).unwrap(), "healthy at the reference: never liquidated");
    }

    #[test]
    fn liquidation_sizing_and_takeover() {
        let v = [view_at(0, px(96.5, 96.5, RiskState::Normal))];
        let slots = [slot(0, 180.0, 100.0)];
        let c = Fp::from_int(1_000);
        assert!(is_liquidatable(c, &slots, &v).unwrap());
        let lp = LiquidationParams::default();
        let size = liquidation_size(c, &slots, &v, 0, &lp).unwrap();
        assert!(size.raw() > 0 && size <= Fp::from_int(180));
        let tp = takeover_price(&v[0].px, 1, &lp, size).unwrap();
        assert!(tp < Fp::from_f64(96.5) && tp > Fp::from_f64(96.0));
        let mut ins = Fp::from_int(10);
        assert_eq!(absorb(Fp::from_int(-25), &mut ins).unwrap(), (Fp::from_int(10), Fp::from_int(15)));
        assert_eq!(ins, Fp::ZERO);
    }

    #[test]
    fn fills_conserve_value_between_counterparties() {
        let mut a = Position::default();
        let mut b = Position::default();
        let mut ca = fill(&mut a, Fp::from_int(5), Fp::from_int(100), Fp::ZERO).unwrap();
        let mut cb = fill(&mut b, Fp::from_int(-5), Fp::from_int(100), Fp::ZERO).unwrap();
        ca = ca.add(fill(&mut a, Fp::from_int(-5), Fp::from_int(107), Fp::ZERO).unwrap()).unwrap();
        cb = cb.add(fill(&mut b, Fp::from_int(5), Fp::from_int(107), Fp::ZERO).unwrap()).unwrap();
        assert_eq!(ca, Fp::from_int(35));
        assert!(ca.add(cb).unwrap().raw() <= 0, "zero-sum, rounding favors the system");
        assert!(increases(Fp::from_int(1), Fp::from_int(2)));
        assert!(!increases(Fp::from_int(2), Fp::from_int(1)));
        assert!(increases(Fp::from_int(2), Fp::from_int(-1)));
    }

    #[test]
    fn desert_mode_trigger_and_close() {
        assert!(!desert_due(1_000, 900, 100));
        assert!(desert_due(1_001, 900, 100));
        assert!(!desert_due(u64::MAX, 0, 0), "zero disables the trigger");
        let mut long = slot(0, 2.0, 100.0);
        long.open_bids = Fp::from_int(3);
        assert_eq!(desert_close(&mut long, Fp::from_int(110), Fp::ZERO).unwrap(), Fp::from_int(20));
        assert!(long.pos.base.is_zero() && long.open_bids.is_zero());
        let mut short = slot(0, -2.0, 100.0);
        assert_eq!(desert_close(&mut short, Fp::from_int(110), Fp::ZERO).unwrap(), Fp::from_int(-20));
    }

    #[test]
    fn receipt_ratio_and_bond() {
        let h = Health { equity: Fp::from_int(50), initial: Fp::ZERO, maintenance: Fp::from_int(100), notional: Fp::ZERO };
        assert_eq!(margin_ratio_bps(&h), 5_000);
        let h = Health { equity: Fp::from_int(-5), ..h };
        assert_eq!(margin_ratio_bps(&h), 0);
        assert_eq!(required_bond(1_000, 0, 100_000), 1_000);
        // 20% odds at a 10x multiplier triples the bond.
        assert_eq!(required_bond(1_000, 2_000, 100_000), 3_000);
        assert_eq!(required_bond(1_000, 10_000, 100_000), 11_000);
    }

}
