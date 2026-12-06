//! Logarithmic market scoring rule (Hanson), the fallback canary AMM.
//!
//! Cost function `C(q) = b * ln(exp(q_yes / b) + exp(q_no / b))`, YES price
//! `exp(q_yes / b) / (exp(q_yes / b) + exp(q_no / b))`. The market maker's
//! worst-case loss is `b * ln 2`, which the creator escrows as subsidy, so the
//! market is always fully collateralized: escrow + collected costs >=
//! max(q_yes, q_no) at all times.

use super::{OutcomeAmm, Side, P_MAX, P_MIN};
use crate::{Fp, MResult, MathError};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Lmsr {
    pub b: Fp,
    pub q_yes: Fp,
    pub q_no: Fp,
    /// Collateral held: subsidy plus net trading proceeds.
    pub escrow: Fp,
}

impl Lmsr {
    /// New market at 50/50. Returns the market and the subsidy to escrow.
    pub fn new(b: Fp) -> MResult<(Lmsr, Fp)> {
        Self::new_at(b, Fp::HALF)
    }

    /// New market whose starting YES price is `price`. Seeds the outstanding
    /// share vector so that `q_yes - q_no = b * ln(p / (1 - p))`, both
    /// non-negative, and escrows exactly what full collateralization needs.
    pub fn new_at(b: Fp, price: Fp) -> MResult<(Lmsr, Fp)> {
        if b.raw() <= 0 || price < P_MIN || price > P_MAX {
            return Err(MathError::InvalidInput);
        }
        let logit = price.div_down(Fp::ONE.sub(price)?)?.ln()?.mul_down(b)?;
        let (q_yes, q_no) = if logit.is_neg() { (Fp::ZERO, logit.neg()?) } else { (logit, Fp::ZERO) };
        let mut m = Lmsr { b, q_yes, q_no, escrow: Fp::ZERO };
        // Any future state q' satisfies max(q') <= C(q'), so the payout never
        // exceeds escrow C(q) + (C(q') - C(q)) = C(q'). Escrowing C(q) keeps
        // the market fully collateralized forever; C(q) <= max(q) + b ln 2.
        m.escrow = Fp(m.cost()?.raw() + 1);
        let deposit = m.escrow;
        Ok((m, deposit))
    }

    /// C(q) with the log-sum-exp shift for stability.
    pub fn cost(&self) -> MResult<Fp> {
        Self::cost_at(self.b, self.q_yes, self.q_no)
    }

    fn cost_at(b: Fp, qy: Fp, qn: Fp) -> MResult<Fp> {
        let m = qy.max(qn);
        let ey = qy.sub(m)?.div_down(b)?.exp()?;
        let en = qn.sub(m)?.div_down(b)?.exp()?;
        m.add(b.mul_down(ey.add(en)?.ln()?)?)
    }

    fn price_at(b: Fp, qy: Fp, qn: Fp) -> MResult<Fp> {
        // 1 / (1 + exp((qn - qy) / b)), clamped exponent
        let z = qn.sub(qy)?.div_down(b)?.clamp(Fp::from_int(-40), Fp::from_int(40));
        Fp::ONE.div_down(Fp::ONE.add(z.exp()?)?)
    }

    fn moved(&self, side: Side, delta: Fp) -> MResult<(Fp, Fp)> {
        match side {
            Side::Yes => Ok((self.q_yes.add(delta)?, self.q_no)),
            Side::No => Ok((self.q_yes, self.q_no.add(delta)?)),
        }
    }

    fn check_band(b: Fp, qy: Fp, qn: Fp) -> MResult<()> {
        let p = Self::price_at(b, qy, qn)?;
        if p < P_MIN || p > P_MAX {
            return Err(MathError::InsufficientLiquidity);
        }
        Ok(())
    }

    /// Full-collateralization check: escrow covers the worst outcome.
    pub fn is_solvent(&self) -> bool {
        self.escrow >= self.q_yes.max(self.q_no)
    }
}

impl OutcomeAmm for Lmsr {
    fn price(&self, side: Side) -> MResult<Fp> {
        let p = Self::price_at(self.b, self.q_yes, self.q_no)?;
        match side {
            Side::Yes => Ok(p),
            Side::No => Fp::ONE.sub(p),
        }
    }

    fn quote_buy(&self, side: Side, shares: Fp) -> MResult<Fp> {
        if shares.is_neg() {
            return Err(MathError::InvalidInput);
        }
        let (qy, qn) = self.moved(side, shares)?;
        Self::check_band(self.b, qy, qn)?;
        // Round the new cost up and old cost down: trader pays the ceiling.
        let c = Self::cost_at(self.b, qy, qn)?.sub(self.cost()?)?;
        Ok(Fp(c.raw() + 1).clamp(Fp::ZERO, shares))
    }

    fn quote_sell(&self, side: Side, shares: Fp) -> MResult<Fp> {
        if shares.is_neg() {
            return Err(MathError::InvalidInput);
        }
        let cur = match side {
            Side::Yes => self.q_yes,
            Side::No => self.q_no,
        };
        if shares > cur {
            return Err(MathError::InsufficientLiquidity);
        }
        let (qy, qn) = self.moved(side, shares.neg()?)?;
        Self::check_band(self.b, qy, qn)?;
        let k = self.cost()?.sub(Self::cost_at(self.b, qy, qn)?)?;
        Ok(Fp(k.raw() - 1).clamp(Fp::ZERO, shares))
    }

    fn buy(&mut self, side: Side, shares: Fp) -> MResult<Fp> {
        let c = self.quote_buy(side, shares)?;
        let (qy, qn) = self.moved(side, shares)?;
        self.q_yes = qy;
        self.q_no = qn;
        self.escrow = self.escrow.add(c)?;
        if !self.is_solvent() {
            return Err(MathError::Insolvent);
        }
        Ok(c)
    }

    fn sell(&mut self, side: Side, shares: Fp) -> MResult<Fp> {
        let k = self.quote_sell(side, shares)?;
        let (qy, qn) = self.moved(side, shares.neg()?)?;
        self.q_yes = qy;
        self.q_no = qn;
        self.escrow = self.escrow.sub(k)?;
        if !self.is_solvent() {
            return Err(MathError::Insolvent);
        }
        Ok(k)
    }

    fn cost_to_price(&self, side: Side, target: Fp) -> MResult<Fp> {
        let target = target.clamp(P_MIN, P_MAX);
        if self.price(side)? >= target {
            return Ok(Fp::ZERO);
        }
        // Needed gap q_side - q_other = b * logit(target).
        let gap = target.div_down(Fp::ONE.sub(target)?)?.ln()?.mul_down(self.b)?;
        let (mine, other) = match side {
            Side::Yes => (self.q_yes, self.q_no),
            Side::No => (self.q_no, self.q_yes),
        };
        let delta = other.add(gap)?.sub(mine)?.max(Fp::ZERO);
        let (qy, qn) = self.moved(side, delta)?;
        Self::cost_at(self.b, qy, qn)?.sub(self.cost()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starts_at_half_with_ln2_subsidy() {
        let (m, s) = Lmsr::new(Fp::from_int(100)).unwrap();
        assert_eq!(m.price(Side::Yes).unwrap(), Fp::HALF);
        assert!((s.to_f64() - 100.0 * std::f64::consts::LN_2).abs() < 1e-6);
    }

    #[test]
    fn new_at_price() {
        for p in [0.02, 0.3, 0.5, 0.9] {
            let (m, _) = Lmsr::new_at(Fp::from_int(50), Fp::from_f64(p)).unwrap();
            assert!((m.price(Side::Yes).unwrap().to_f64() - p).abs() < 1e-9);
            assert!(m.is_solvent());
        }
    }

    #[test]
    fn buy_sell_round_trip_loses() {
        let (mut m, _) = Lmsr::new(Fp::from_int(100)).unwrap();
        let c = m.buy(Side::Yes, Fp::from_int(40)).unwrap();
        let k = m.sell(Side::Yes, Fp::from_int(40)).unwrap();
        assert!(k <= c);
        assert!(m.is_solvent());
    }

    #[test]
    fn cost_matches_closed_form() {
        let (m, _) = Lmsr::new(Fp::from_int(100)).unwrap();
        let c = m.quote_buy(Side::Yes, Fp::from_int(30)).unwrap().to_f64();
        let want = 100.0 * ((0.3f64).exp() + 1.0).ln() - 100.0 * 2f64.ln();
        assert!((c - want).abs() < 1e-8);
    }

    #[test]
    fn worst_case_loss_bounded() {
        let (mut m, s) = Lmsr::new(Fp::from_int(100)).unwrap();
        // Push YES to the band edge in chunks.
        while m.buy(Side::Yes, Fp::from_int(25)).is_ok() {}
        let paid = m.escrow.sub(s).unwrap();
        let liability = m.q_yes;
        assert!(liability.sub(paid).unwrap() <= s, "maker loss within b ln 2");
        assert!(m.is_solvent());
    }

    #[test]
    fn cost_to_price_reaches_target() {
        let (m, _) = Lmsr::new(Fp::from_int(80)).unwrap();
        let c = m.cost_to_price(Side::No, Fp::from_f64(0.7)).unwrap();
        let s = m.shares_for_collateral(Side::No, c).unwrap();
        let mut n = m;
        n.buy(Side::No, s).unwrap();
        assert!((n.price(Side::No).unwrap().to_f64() - 0.7).abs() < 1e-4);
    }
}
