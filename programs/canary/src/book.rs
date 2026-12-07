//! Pure accounting for one canary pool, independent of Anchor so it can be
//! unit-tested and fuzzed on the host.
//!
//! Complete-set model: every unit of collateral in the vault backs exactly
//! one YES and one NO token. `sets` is the vault balance (always a whole
//! number of collateral base units). With `T_yes`, `T_no` the trader-held
//! token supplies, the book maintains the identities
//!
//! ```text
//! sets = x + lp_yes + T_yes = y + lp_no + T_no
//! ```
//!
//! where `x`, `y` are the pm-AMM reserves and `lp_yes`, `lp_no` are claims
//! of the liquidity provider (initial surplus side, liquidity released by
//! time decay, and rounding dust). At settlement every winning token pays one
//! unit (Void pays half a unit to each side), so total claims equal `sets`
//! exactly and the vault is always solvent.

use canary_math::amm::pmamm::PmAmm;
use canary_math::amm::{buy_checked, sell_checked, PoolCurve, Side};
use canary_math::{Fp, MResult, MathError};

/// Collateral and outcome tokens share this many decimals (devnet USDC: 6).
pub const DECIMALS: u32 = 6;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Open,
    Yes,
    No,
    Void,
}

/// Pool accounting over any [`PoolCurve`]. The default curve is the native
/// pm-AMM; see `crate::backend` for how a pool selects its curve.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Book<A: PoolCurve = PmAmm> {
    pub amm: A,
    pub sets: Fp,
    pub lp_yes: Fp,
    pub lp_no: Fp,
}

/// Result of a trade in base units.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fill {
    pub shares: u64,
    pub collateral: u64,
}

pub fn units_fp(units: u64) -> MResult<Fp> {
    Fp::from_units(units, DECIMALS)
}

impl Book<PmAmm> {
    /// Seed a native pm-AMM pool. Returns the book and the collateral (base
    /// units) the LP must deposit.
    pub fn open(l0: Fp, price: Fp, t_start: i64, t_end: i64) -> MResult<(Book, u64)> {
        let (amm, deposit) = PmAmm::new(l0, price, t_start, t_end)?;
        Book::seed(amm, deposit)
    }
}

impl<A: PoolCurve + Copy> Book<A> {
    /// Wrap a freshly created curve whose reserves need `deposit` collateral.
    pub fn seed(amm: A, deposit: Fp) -> MResult<(Book<A>, u64)> {
        let units = deposit.to_units_up(DECIMALS)?;
        let sets = units_fp(units)?;
        let (x, y) = amm.reserves();
        let book = Book { amm, sets, lp_yes: sets.sub(x)?, lp_no: sets.sub(y)? };
        Ok((book, units))
    }

    /// Advance time, moving decayed liquidity to the LP claims.
    pub fn decay_to(&mut self, t: i64) -> MResult<()> {
        let (rx, ry) = self.amm.decay_to(t)?;
        self.lp_yes = self.lp_yes.add(rx)?;
        self.lp_no = self.lp_no.add(ry)?;
        Ok(())
    }

    fn credit_dust(&mut self, dust: Fp) -> MResult<()> {
        debug_assert!(!dust.is_neg());
        self.lp_yes = self.lp_yes.add(dust)?;
        self.lp_no = self.lp_no.add(dust)?;
        Ok(())
    }

    /// Buy exactly `shares` base units of `side`, paying at most `max_cost`.
    pub fn buy(&mut self, side: Side, shares: u64, max_cost: u64) -> MResult<Fill> {
        let s = units_fp(shares)?;
        let mut amm = self.amm;
        let c = buy_checked(&mut amm, side, s, Fp::MAX)?;
        let cost = c.to_units_up(DECIMALS)?;
        if cost > max_cost {
            return Err(MathError::SlippageExceeded);
        }
        let paid = units_fp(cost)?;
        self.amm = amm;
        self.sets = self.sets.add(paid)?;
        self.credit_dust(paid.sub(c)?)?;
        Ok(Fill { shares, collateral: cost })
    }

    /// Sell exactly `shares` base units of `side`, receiving at least `min_out`.
    pub fn sell(&mut self, side: Side, shares: u64, min_out: u64) -> MResult<Fill> {
        let s = units_fp(shares)?;
        let mut amm = self.amm;
        let k = sell_checked(&mut amm, side, s, Fp::ZERO)?;
        let out = k.to_units_down(DECIMALS)?;
        if out < min_out {
            return Err(MathError::SlippageExceeded);
        }
        let paid = units_fp(out)?;
        self.amm = amm;
        self.sets = self.sets.sub(paid)?;
        self.credit_dust(k.sub(paid)?)?;
        Ok(Fill { shares, collateral: out })
    }

    /// Largest trade allowed now: `max_trade_u` of current liquidity, in
    /// shares. Caps how far one transaction can move the score variable,
    /// which matters most near expiry when liquidity is thin.
    pub fn max_trade_shares(&self, max_trade_u: Fp) -> MResult<u64> {
        self.amm.liquidity()?.mul_down(max_trade_u)?.to_units_down(DECIMALS)
    }

    pub fn price_yes(&self) -> MResult<Fp> {
        self.amm.price(Side::Yes)
    }

    pub fn depth(&self) -> MResult<Fp> {
        self.amm.depth()
    }

    /// YES price and depth in one pass over the curve.
    pub fn price_depth(&self) -> MResult<(Fp, Fp)> {
        self.amm.price_depth()
    }

    /// Collateral (base units) owed to the LP after settlement: its claims
    /// plus the pool's remaining reserves, valued at the outcome, rounded down.
    pub fn lp_payout(&self, outcome: Outcome) -> MResult<u64> {
        let (x, y) = self.amm.reserves();
        let yes = x.add(self.lp_yes)?;
        let no = y.add(self.lp_no)?;
        let v = match outcome {
            Outcome::Yes => yes,
            Outcome::No => no,
            Outcome::Void => yes.add(no)?.div_int(2)?,
            Outcome::Open => return Err(MathError::InvalidInput),
        };
        v.to_units_down(DECIMALS)
    }

    /// Check both complete-set identities against trader supplies.
    pub fn check(&self, trader_yes: u64, trader_no: u64) -> MResult<()> {
        let ty = units_fp(trader_yes)?;
        let tn = units_fp(trader_no)?;
        let (x, y) = self.amm.reserves();
        let a = x.add(self.lp_yes)?.add(ty)?;
        let b = y.add(self.lp_no)?.add(tn)?;
        if a != self.sets || b != self.sets || self.lp_yes.is_neg() || self.lp_no.is_neg() {
            return Err(MathError::Insolvent);
        }
        Ok(())
    }
}

/// Collateral (base units) paid to a holder of `amount` tokens of `side`.
/// Independent of the curve.
pub fn payout(outcome: Outcome, side: Side, amount: u64) -> MResult<u64> {
    Ok(match (outcome, side) {
        (Outcome::Yes, Side::Yes) | (Outcome::No, Side::No) => amount,
        (Outcome::Yes, Side::No) | (Outcome::No, Side::Yes) => 0,
        (Outcome::Void, _) => amount / 2,
        (Outcome::Open, _) => return Err(MathError::InvalidInput),
    })
}

/// Settlement rule. The question is "does the trading feed deviate from the
/// independent reference by at least `threshold_bps` at any observation in
/// the window". Measured against the reference, never the protected feed
/// alone. A window with an observation gap above `max_gap_secs` is Void:
/// the market cannot know what happened in the gap.
pub fn resolve(max_dev_bps: u32, max_gap_secs: u32, threshold_bps: u32, gap_limit_secs: u32) -> Outcome {
    if max_dev_bps >= threshold_bps {
        // A recorded breach is decisive even if the window had gaps.
        Outcome::Yes
    } else if max_gap_secs > gap_limit_secs {
        Outcome::Void
    } else {
        Outcome::No
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book() -> (Book, u64) {
        Book::open(Fp::from_int(5_000), Fp::from_f64(0.1), 0, 3_600).unwrap()
    }

    #[test]
    fn open_is_balanced() {
        let (b, dep) = book();
        assert_eq!(units_fp(dep).unwrap(), b.sets);
        b.check(0, 0).unwrap();
    }

    #[test]
    fn trades_keep_identities_and_vault_whole() {
        let (mut b, dep) = book();
        let mut vault = dep;
        let (mut ty, mut tn) = (0u64, 0u64);
        let script: &[(bool, Side, u64, i64)] = &[
            (true, Side::Yes, 250_000_000, 10),
            (true, Side::No, 75_000_000, 300),
            (false, Side::Yes, 100_000_000, 900),
            (true, Side::Yes, 1_234_567, 1_500),
            (false, Side::No, 75_000_000, 2_400),
            (false, Side::Yes, 151_234_567, 3_000),
        ];
        for &(buy, side, shares, t) in script {
            b.decay_to(t).unwrap();
            if buy {
                let f = b.buy(side, shares, u64::MAX).unwrap();
                vault += f.collateral;
                match side {
                    Side::Yes => ty += shares,
                    Side::No => tn += shares,
                }
            } else {
                let f = b.sell(side, shares, 0).unwrap();
                vault -= f.collateral;
                match side {
                    Side::Yes => ty -= shares,
                    Side::No => tn -= shares,
                }
            }
            assert_eq!(units_fp(vault).unwrap(), b.sets);
            b.check(ty, tn).unwrap();
            assert!(b.amm.is_solvent().unwrap());
        }
        for outcome in [Outcome::Yes, Outcome::No, Outcome::Void] {
            let owed = payout(outcome, Side::Yes, ty).unwrap()
                + payout(outcome, Side::No, tn).unwrap()
                + b.lp_payout(outcome).unwrap();
            assert!(owed <= vault, "{outcome:?}: owed {owed} > vault {vault}");
            assert!(vault - owed <= 3, "dust only");
        }
    }

    #[test]
    fn slippage_and_round_trip() {
        let (mut b, _) = book();
        let q = b.buy(Side::Yes, 10_000_000, u64::MAX).unwrap();
        assert!(b.buy(Side::Yes, 10_000_000, q.collateral).is_err(), "price moved up");
        let s = b.sell(Side::Yes, 10_000_000, 0).unwrap();
        assert!(s.collateral <= q.collateral, "no round-trip profit");
    }

    #[test]
    fn resolution() {
        assert_eq!(resolve(500, 10, 500, 120), Outcome::Yes);
        assert_eq!(resolve(499, 10, 500, 120), Outcome::No);
        assert_eq!(resolve(499, 121, 500, 120), Outcome::Void);
        assert_eq!(resolve(900, 400, 500, 120), Outcome::Yes);
    }

    #[test]
    fn split_and_merge_keep_both_identities() {
        let (mut b, dep) = book();
        let (mut ty, mut tn, mut vault) = (0u64, 0u64, dep);
        // A trader buys YES through the AMM, then splits and merges sets.
        let f = b.buy(Side::Yes, 40_000_000, u64::MAX).unwrap();
        ty += 40_000_000;
        vault += f.collateral;
        for (split, amt) in [(true, 25_000_000u64), (false, 10_000_000), (true, 5_000_000), (false, 20_000_000)] {
            let d = units_fp(amt).unwrap();
            if split {
                b.sets = b.sets.add(d).unwrap();
                (ty, tn, vault) = (ty + amt, tn + amt, vault + amt);
            } else {
                b.sets = b.sets.sub(d).unwrap();
                (ty, tn, vault) = (ty - amt, tn - amt, vault - amt);
            }
            b.check(ty, tn).unwrap();
            assert_eq!(units_fp(vault).unwrap(), b.sets, "vault holds exactly the sets");
        }
        // Every outcome pays out exactly the vault.
        for o in [Outcome::Yes, Outcome::No] {
            let paid = payout(o, Side::Yes, ty).unwrap() + payout(o, Side::No, tn).unwrap() + b.lp_payout(o).unwrap();
            assert!(paid <= vault && vault - paid <= 2, "{o:?}: paid {paid} of {vault}");
        }
    }

}
