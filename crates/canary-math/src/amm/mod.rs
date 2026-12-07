//! Binary outcome AMMs behind one trait.
//!
//! Every canary is a fully collateralized binary market: one unit of
//! collateral mints one YES and one NO share, and a YES+NO pair always redeems
//! for one unit. The AMM only decides prices. Costs are rounded up and
//! proceeds rounded down so the pool can never pay out more than it holds.

pub mod lmsr;
pub mod pmamm;

use crate::{Fp, MResult, MathError};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum Side {
    Yes,
    No,
}

impl Side {
    pub fn other(self) -> Side {
        match self {
            Side::Yes => Side::No,
            Side::No => Side::Yes,
        }
    }
}

/// Price band the AMMs will quote inside. Trades that would push the price
/// outside it fail with `InsufficientLiquidity`.
pub const P_MIN: Fp = Fp(1_000_000_000); // 0.001
pub const P_MAX: Fp = Fp(999_000_000_000); // 0.999

/// Probe size for [`OutcomeAmm::depth`]: five probability points.
pub const DEPTH_PROBE: Fp = Fp(50_000_000_000);

pub trait OutcomeAmm {
    /// Marginal price of `side` in collateral per share.
    fn price(&self, side: Side) -> MResult<Fp>;

    /// Collateral needed to buy exactly `shares` of `side`, rounded up.
    fn quote_buy(&self, side: Side, shares: Fp) -> MResult<Fp>;

    /// Collateral received for selling exactly `shares` of `side`, rounded down.
    fn quote_sell(&self, side: Side, shares: Fp) -> MResult<Fp>;

    /// Execute a buy. Returns collateral paid.
    fn buy(&mut self, side: Side, shares: Fp) -> MResult<Fp>;

    /// Execute a sell. Returns collateral received.
    fn sell(&mut self, side: Side, shares: Fp) -> MResult<Fp>;

    /// Collateral a buyer of `side` would spend to move that side's price to
    /// `target`. Zero if the price is already at or above the target.
    fn cost_to_price(&self, side: Side, target: Fp) -> MResult<Fp>;

    /// Largest number of shares buyable with at most `collateral`, found by
    /// bisection on `quote_buy`. Cost is in [s * p, s] so shares lie in
    /// [collateral, collateral / p].
    fn shares_for_collateral(&self, side: Side, collateral: Fp) -> MResult<Fp> {
        if collateral.raw() <= 0 {
            return Ok(Fp::ZERO);
        }
        let p = self.price(side)?.max(P_MIN);
        let mut lo = Fp::ZERO;
        let mut hi = collateral.div_up(p)?;
        // Shrink hi until it is quotable (trade may hit the price band).
        while hi > lo && self.quote_buy(side, hi).is_err() {
            hi = Fp(lo.raw() + (hi.raw() - lo.raw()) / 2);
        }
        if hi.raw() > 0 && self.quote_buy(side, hi)? <= collateral {
            return Ok(hi);
        }
        for _ in 0..96 {
            if hi.raw() - lo.raw() <= 1 {
                break;
            }
            let mid = Fp(lo.raw() + (hi.raw() - lo.raw()) / 2);
            match self.quote_buy(side, mid) {
                Ok(c) if c <= collateral => lo = mid,
                _ => hi = mid,
            }
        }
        Ok(lo)
    }

    /// Liquidity depth: the smaller of the collateral needed to push the YES
    /// price up by [`DEPTH_PROBE`] and down by the same amount. The risk
    /// controller weights canary odds by this number so that odds pushed
    /// without depth carry little weight.
    fn depth(&self) -> MResult<Fp> {
        let p = self.price(Side::Yes)?;
        let up = p.add(DEPTH_PROBE)?.min(P_MAX);
        let dn = Fp::ONE.sub(p)?.add(DEPTH_PROBE)?.min(P_MAX);
        let a = self.cost_to_price(Side::Yes, up)?;
        let b = self.cost_to_price(Side::No, dn)?;
        Ok(a.min(b))
    }

    /// YES price and [`depth`](OutcomeAmm::depth) together, for curves that
    /// can share the work.
    fn price_depth(&self) -> MResult<(Fp, Fp)> {
        Ok((self.price(Side::Yes)?, self.depth()?))
    }
}

/// What a canary pool needs from its market maker, on top of pricing and
/// trading: the outcome-token reserves it holds, its current liquidity, and
/// time decay. This is the swap point for the pool's curve. Canary Markets
/// ships one implementation, [`pmamm::PmAmm`], an implementation of
/// Paradigm's published pm-AMM design for outcome tokens. Another curve (for
/// example an adapter over an external program) plugs in by implementing
/// this trait; the pool accounting in `programs/canary/src/book.rs` is
/// generic over it and does not change.
pub trait PoolCurve: OutcomeAmm {
    /// Outcome tokens (YES, NO) held by the curve.
    fn reserves(&self) -> (Fp, Fp);
    /// Current liquidity, used to cap trade size.
    fn liquidity(&self) -> MResult<Fp>;
    /// Advance to time `t`. Returns the (YES, NO) tokens released from the
    /// curve, which the pool credits to its liquidity provider.
    fn decay_to(&mut self, t: i64) -> MResult<(Fp, Fp)>;
}

/// Buy with slippage protection: fails if cost exceeds `max_cost`.
pub fn buy_checked<A: OutcomeAmm + ?Sized>(amm: &mut A, side: Side, shares: Fp, max_cost: Fp) -> MResult<Fp> {
    let c = amm.quote_buy(side, shares)?;
    if c > max_cost {
        return Err(MathError::SlippageExceeded);
    }
    amm.buy(side, shares)
}

/// Sell with slippage protection: fails if proceeds fall below `min_out`.
pub fn sell_checked<A: OutcomeAmm + ?Sized>(amm: &mut A, side: Side, shares: Fp, min_out: Fp) -> MResult<Fp> {
    let c = amm.quote_sell(side, shares)?;
    if c < min_out {
        return Err(MathError::SlippageExceeded);
    }
    amm.sell(side, shares)
}
