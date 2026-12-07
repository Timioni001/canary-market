//! Escrowed canary order book: the three match types of a conditional-token
//! exchange, with every amount locked at order time.
//!
//! An order is a PDA that escrows what it may spend: collateral for a buy
//! (`size * price / 10_000`), outcome tokens for a sell (`size`). A match
//! moves only escrowed balances, so it can never fail because a trader
//! moved funds between match and settlement (no ghost fills).
//!
//! - **Direct**: a buy and a sell of the same side cross (`buy >= sell`).
//!   Tokens move to the buyer at the sell price; the buyer's price
//!   improvement is refunded from its escrow.
//! - **Mint**: a buy of YES and a buy of NO whose prices sum to at least 1.
//!   Their collateral splits a complete set: YES to one, NO to the other.
//! - **Merge**: a sell of YES and a sell of NO whose prices sum to at most
//!   1. The tokens merge back into a complete set and the collateral pays
//!   both sellers.
//!
//! Prices are in bps of one collateral unit. Sizes are token base units and
//! must be multiples of `SIZE_STEP`, so every amount is exact.

use canary_math::{MResult, MathError};

pub const SIZE_STEP: u64 = 10_000;
pub const MATCH_DIRECT: u8 = 0;
pub const MATCH_MINT: u8 = 1;
pub const MATCH_MERGE: u8 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OrderView {
    /// 0 YES, 1 NO.
    pub side: u8,
    pub buy: bool,
    pub price_bps: u16,
    pub remaining: u64,
}

/// Collateral or tokens each leg moves, in base units.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Legs {
    /// Collateral released from a's escrow (direct, mint) or paid to a (merge).
    pub a_collateral: u64,
    /// Collateral released from b's escrow (mint) or paid to b (direct, merge).
    pub b_collateral: u64,
    /// Collateral refunded to a (price improvement or surplus).
    pub a_refund: u64,
    /// Collateral that enters (mint) or leaves (merge) the pool vault.
    pub pool_sets: u64,
}

/// Collateral escrowed by a buy of `size` at `price_bps`.
pub fn cost(size: u64, price_bps: u16) -> MResult<u64> {
    if size % SIZE_STEP != 0 {
        return Err(MathError::InvalidInput);
    }
    Ok(size / SIZE_STEP * price_bps as u64)
}

pub fn valid_order(price_bps: u16, size: u64) -> bool {
    price_bps > 0 && price_bps < 10_000 && size > 0 && size % SIZE_STEP == 0
}

/// Amounts for matching `size` between orders `a` and `b`.
pub fn legs(kind: u8, a: &OrderView, b: &OrderView, size: u64) -> MResult<Legs> {
    if size == 0 || size % SIZE_STEP != 0 || size > a.remaining || size > b.remaining {
        return Err(MathError::InvalidInput);
    }
    let (pa, pb) = (a.price_bps as u64, b.price_bps as u64);
    let k = size / SIZE_STEP;
    match kind {
        MATCH_DIRECT => {
            // a buys what b sells, at b's price.
            if !(a.buy && !b.buy && a.side == b.side && pa >= pb) {
                return Err(MathError::InvalidInput);
            }
            Ok(Legs { a_collateral: k * pa, b_collateral: k * pb, a_refund: k * (pa - pb), pool_sets: 0 })
        }
        MATCH_MINT => {
            if !(a.buy && b.buy && a.side == 0 && b.side == 1 && pa + pb >= 10_000) {
                return Err(MathError::InvalidInput);
            }
            Ok(Legs { a_collateral: k * pa, b_collateral: k * pb, a_refund: k * (pa + pb - 10_000), pool_sets: size })
        }
        MATCH_MERGE => {
            if !(!a.buy && !b.buy && a.side == 0 && b.side == 1 && pa + pb <= 10_000) {
                return Err(MathError::InvalidInput);
            }
            // Each seller gets its price; the spread goes to a.
            Ok(Legs { a_collateral: k * pa, b_collateral: k * pb, a_refund: k * (10_000 - pa - pb), pool_sets: size })
        }
        _ => Err(MathError::InvalidInput),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn o(side: u8, buy: bool, price_bps: u16, remaining: u64) -> OrderView {
        OrderView { side, buy, price_bps, remaining }
    }

    #[test]
    fn direct_match_at_the_sell_price() {
        let l = legs(MATCH_DIRECT, &o(0, true, 6_000, 1_000_000), &o(0, false, 5_500, 500_000), 500_000).unwrap();
        // 0.5 token: buyer escrowed 0.30, seller gets 0.275, buyer refunded 0.025.
        assert_eq!(l, Legs { a_collateral: 300_000, b_collateral: 275_000, a_refund: 25_000, pool_sets: 0 });
        assert_eq!(l.a_collateral, l.b_collateral + l.a_refund, "escrow fully accounted");
        assert!(legs(MATCH_DIRECT, &o(0, true, 5_000, 10_000), &o(0, false, 5_500, 10_000), 10_000).is_err(), "no cross");
        assert!(legs(MATCH_DIRECT, &o(0, true, 6_000, 10_000), &o(1, false, 5_500, 10_000), 10_000).is_err(), "different sides");
    }

    #[test]
    fn mint_and_merge_conserve_collateral() {
        let l = legs(MATCH_MINT, &o(0, true, 3_000, 1_000_000), &o(1, true, 7_200, 1_000_000), 1_000_000).unwrap();
        // Escrows release 0.30 + 0.72; one complete set costs 1.00; 0.02 back to a.
        assert_eq!(l.a_collateral + l.b_collateral, l.pool_sets + l.a_refund);
        assert!(legs(MATCH_MINT, &o(0, true, 3_000, 10_000), &o(1, true, 6_000, 10_000), 10_000).is_err(), "sum below 1");
        let m = legs(MATCH_MERGE, &o(0, false, 3_000, 1_000_000), &o(1, false, 6_500, 1_000_000), 1_000_000).unwrap();
        // The set releases 1.00: 0.30 + 0.65 to the sellers, 0.05 spread to a.
        assert_eq!(m.a_collateral + m.b_collateral + m.a_refund, m.pool_sets);
        assert!(legs(MATCH_MERGE, &o(0, false, 5_000, 10_000), &o(1, false, 5_500, 10_000), 10_000).is_err(), "sum above 1");
    }

    #[test]
    fn sizes_are_exact_steps_within_remaining() {
        assert!(cost(15_000, 5_000).is_err());
        assert_eq!(cost(20_000, 5_000).unwrap(), 10_000);
        assert!(!valid_order(10_000, 10_000) && !valid_order(5_000, 5));
        assert!(legs(MATCH_DIRECT, &o(0, true, 6_000, 10_000), &o(0, false, 5_000, 10_000), 20_000).is_err());
    }
}
