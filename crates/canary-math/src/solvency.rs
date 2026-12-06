//! The global solvency invariant.
//!
//! Total claims on the system never exceed total collateral plus the
//! insurance fund. "Claims" are every party's withdrawable value: trader
//! equity (clamped at zero: a negative account is bad debt, not a claim),
//! LP tranche balances, and outstanding canary payouts. Every state-changing
//! instruction checks this after it runs, and the fuzz targets check it after
//! every step.

use crate::{Fp, MResult, MathError};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Ledger {
    /// Tokens actually held by the protocol's vaults (excluding insurance).
    pub collateral: Fp,
    /// Tokens held by the insurance fund.
    pub insurance: Fp,
    /// Sum of positive trader equities.
    pub trader_claims: Fp,
    /// LP tranche balances.
    pub lp_claims: Fp,
    /// Maximum outstanding canary payout (full collateralization means this is
    /// already backed 1:1 inside `collateral`).
    pub canary_claims: Fp,
    /// Accumulated unabsorbed bad debt (should be zero unless ADL is pending).
    pub bad_debt: Fp,
}

impl Ledger {
    pub fn total_claims(&self) -> MResult<Fp> {
        self.trader_claims.add(self.lp_claims)?.add(self.canary_claims)
    }

    pub fn backing(&self) -> MResult<Fp> {
        self.collateral.add(self.insurance)
    }

    /// Ok if claims <= collateral + insurance.
    pub fn check(&self) -> MResult<()> {
        if self.collateral.is_neg() || self.insurance.is_neg() || self.trader_claims.is_neg() || self.lp_claims.is_neg() {
            return Err(MathError::Insolvent);
        }
        if self.total_claims()? > self.backing()? {
            return Err(MathError::Insolvent);
        }
        Ok(())
    }

    /// Surplus (or deficit if negative) of backing over claims.
    pub fn surplus(&self) -> MResult<Fp> {
        self.backing()?.sub(self.total_claims()?)
    }
}

/// Absorb `loss` with the insurance fund first; return what remains for ADL.
pub fn absorb_with_insurance(insurance: &mut Fp, loss: Fp) -> MResult<Fp> {
    if loss.is_neg() {
        return Err(MathError::InvalidInput);
    }
    let used = loss.min(*insurance);
    *insurance = insurance.sub(used)?;
    loss.sub(used)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invariant() {
        let mut l = Ledger { collateral: Fp::from_int(100), insurance: Fp::from_int(10), trader_claims: Fp::from_int(105), ..Default::default() };
        l.check().unwrap();
        l.trader_claims = Fp::from_int(111);
        assert_eq!(l.check(), Err(MathError::Insolvent));
    }

    #[test]
    fn insurance_first() {
        let mut ins = Fp::from_int(50);
        assert_eq!(absorb_with_insurance(&mut ins, Fp::from_int(30)).unwrap(), Fp::ZERO);
        assert_eq!(ins, Fp::from_int(20));
        assert_eq!(absorb_with_insurance(&mut ins, Fp::from_int(30)).unwrap(), Fp::from_int(10));
        assert_eq!(ins, Fp::ZERO);
    }
}
