//! Host-testable protection rules: tranche waterfall, auto-protection
//! budget, and on-chain re-derivation of a hedge's coverage requirement.

use canary_math::hedge::{self, HedgePlan, Offer, Scenario, MAX_LEGS};
use canary_math::{Fp, MResult, MathError};

pub const YEAR_SECS: i64 = 365 * 86_400;

/// Senior and junior tranche values (quote, Fp).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Tranches {
    pub senior: Fp,
    pub junior: Fp,
}

impl Tranches {
    pub fn total(&self) -> MResult<Fp> {
        self.senior.add(self.junior)
    }

    /// Distribute the change in NAV since the last mark.
    ///
    /// Gains: the senior tranche earns up to its target rate on its value
    /// over `dt` seconds; everything above goes to the junior tranche.
    /// Losses: the junior tranche absorbs first; the senior tranche only
    /// once the junior tranche is exhausted.
    pub fn apply_pnl(&mut self, pnl: Fp, senior_target_bps: u32, dt: i64) -> MResult<()> {
        if pnl.raw() >= 0 {
            let accrual = self
                .senior
                .mul_down(Fp::from_bps(senior_target_bps as i64))?
                .mul_int(dt.max(0) as i128)?
                .div_int(YEAR_SECS as i128)?;
            let to_senior = pnl.min(accrual);
            self.senior = self.senior.add(to_senior)?;
            self.junior = self.junior.add(pnl.sub(to_senior)?)?;
        } else {
            let loss = pnl.neg()?;
            let from_junior = loss.min(self.junior);
            self.junior = self.junior.sub(from_junior)?;
            self.senior = self.senior.sub(loss.sub(from_junior)?)?.max(Fp::ZERO);
        }
        Ok(())
    }
}

/// Shares for a deposit of `amount` into a tranche worth `value` with
/// `shares` outstanding (rounded down: depositors never dilute others).
pub fn shares_for_deposit(amount: Fp, value: Fp, shares: Fp) -> MResult<Fp> {
    if shares.is_zero() || value.raw() <= 0 {
        return Ok(amount);
    }
    match amount.mul_down(shares) {
        Ok(x) => x.div_down(value),
        // A nearly wiped-out tranche can carry far more shares than value:
        // take the ratio first. Both steps round down.
        Err(MathError::Overflow) => amount.div_down(value)?.mul_down(shares),
        Err(e) => Err(e),
    }
}

/// Value paid for redeeming `burn` shares (rounded down).
pub fn value_for_shares(burn: Fp, value: Fp, shares: Fp) -> MResult<Fp> {
    if shares.raw() <= 0 || burn > shares {
        return Err(MathError::InvalidInput);
    }
    match value.mul_down(burn) {
        Ok(x) => x.div_down(shares),
        // Same overflow as shares_for_deposit: ratio first, rounded down.
        Err(MathError::Overflow) => burn.div_down(shares)?.mul_down(value),
        Err(e) => Err(e),
    }
}

/// Desert Mode withdrawal in seniority order. The senior tranche is paid
/// first from idle cash; the junior tranche only from cash beyond what the
/// whole senior tranche is owed. Returns the amount payable now (base units).
pub fn desert_payable(senior: bool, owed: u64, idle: u64, senior_value: u64) -> u64 {
    if senior {
        owed.min(idle)
    } else {
        owed.min(idle.saturating_sub(senior_value))
    }
}

/// Clearing backstop: how much of the perp engine's bad debt the vault
/// covers now, limited by its idle cash and the tranches' total value.
pub fn backstop_amount(deficit: u64, idle: u64, tranche_value: u64) -> u64 {
    deficit.min(idle).min(tranche_value)
}

/// Remaining auto-protection budget in the current epoch.
pub fn budget_left(nav: Fp, budget_bps: u32, spent: Fp) -> MResult<Fp> {
    nav.mul_down(Fp::from_bps(budget_bps as i64))?.sub_floor0(spent)
}

/// Re-derive the coverage requirement of a hedge from the user's real
/// position and the pools' live prices, then check the submitted shares
/// against it. The client's solver output is never trusted for the
/// requirement itself.
pub fn check_hedge(scen: &[Scenario], offers: &[Offer], shares: &[Fp], alpha: Fp, worst_drift_bps: u32) -> MResult<HedgePlan> {
    if shares.len() != offers.len() || shares.len() > MAX_LEGS {
        return Err(MathError::InvalidInput);
    }
    let reference = hedge::optimize(scen, offers, alpha, worst_drift_bps)?;
    let mut plan = reference;
    plan.shares = [Fp::ZERO; MAX_LEGS];
    plan.shares[..shares.len()].copy_from_slice(shares);
    // Allow rounding of share amounts to token units.
    hedge::verify(&plan, Fp::from_bps(1))?;
    Ok(plan)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waterfall_junior_first() {
        let mut t = Tranches { senior: Fp::from_int(1_000), junior: Fp::from_int(200) };
        // One year of gains: senior target 5% = 50, rest to junior.
        t.apply_pnl(Fp::from_int(80), 500, YEAR_SECS).unwrap();
        assert_eq!(t.senior, Fp::from_int(1_050));
        assert_eq!(t.junior, Fp::from_int(230));
        // A loss smaller than junior leaves senior whole.
        t.apply_pnl(Fp::from_int(-200), 500, 0).unwrap();
        assert_eq!(t.senior, Fp::from_int(1_050));
        assert_eq!(t.junior, Fp::from_int(30));
        // A bigger loss reaches senior only after junior is gone.
        t.apply_pnl(Fp::from_int(-80), 500, 0).unwrap();
        assert_eq!(t.junior, Fp::ZERO);
        assert_eq!(t.senior, Fp::from_int(1_000));
        assert_eq!(t.total().unwrap(), Fp::from_int(1_000));
    }

    #[test]
    fn shares_round_against_the_actor() {
        let s = shares_for_deposit(Fp::from_int(100), Fp::from_int(300), Fp::from_int(200)).unwrap();
        assert!(s.mul_down(Fp::from_int(300)).unwrap().div_down(Fp::from_int(200)).unwrap() <= Fp::from_int(100));
        let v = value_for_shares(Fp::from_int(50), Fp::from_int(300), Fp::from_int(200)).unwrap();
        assert_eq!(v, Fp::from_int(75));
        assert!(value_for_shares(Fp::from_int(201), Fp::from_int(300), Fp::from_int(200)).is_err());
        // A nearly wiped-out tranche: huge share count, tiny value, no overflow.
        let (huge, value) = (Fp::from_int(10_000_000_000_000), Fp::from_int(100_000));
        assert!(value.mul_down(huge).is_err());
        assert_eq!(shares_for_deposit(value, value, huge).unwrap(), huge);
        assert_eq!(value_for_shares(huge, value, huge).unwrap(), value);
        assert!(value_for_shares(huge.div_down(Fp::from_int(3)).unwrap(), value, huge).unwrap() <= Fp::from_ratio(100_000, 3).unwrap());
        assert_eq!(budget_left(Fp::from_int(10_000), 100, Fp::from_int(30)).unwrap(), Fp::from_int(70));
        assert_eq!(budget_left(Fp::from_int(10_000), 100, Fp::from_int(130)).unwrap(), Fp::ZERO);
    }

    #[test]
    fn hedge_requirement_is_recomputed() {
        let scen = hedge::perp_loss_curve(Fp::from_int(10_000), Fp::from_int(1_000), Fp::from_bps(300), Fp::from_bps(100), &[0, 200, 500, 1_000]).unwrap();
        let scen = &scen[..4];
        let offers = [
            Offer { threshold_bps: 200, price: Fp::from_f64(0.2) },
            Offer { threshold_bps: 500, price: Fp::from_f64(0.08) },
            Offer { threshold_bps: 1_000, price: Fp::from_f64(0.02) },
        ];
        let alpha = Fp::from_f64(0.8);
        let plan = hedge::optimize(scen, &offers, alpha, 1_500).unwrap();
        let ok = check_hedge(scen, &offers, &plan.shares[..3], alpha, 1_500);
        assert!(ok.is_ok());
        // Under-covering the first leg is refused even if the client claims a
        // lower requirement.
        let mut short = [plan.shares[0], plan.shares[1], plan.shares[2]];
        short[0] = short[0].div_int(2).unwrap();
        assert!(check_hedge(scen, &offers, &short, alpha, 1_500).is_err());
    }

    #[test]
    fn desert_withdrawals_follow_seniority() {
        // 100 idle, senior owed 80 in total.
        assert_eq!(desert_payable(true, 50, 100, 80), 50);
        assert_eq!(desert_payable(false, 50, 100, 80), 20, "junior only beyond the senior claim");
        // Cash short: senior still first, junior nothing.
        assert_eq!(desert_payable(true, 80, 60, 80), 60);
        assert_eq!(desert_payable(false, 10, 60, 80), 0);
    }

    #[test]
    fn backstop_takes_junior_before_senior() {
        assert_eq!(backstop_amount(30, 100, 70), 30);
        assert_eq!(backstop_amount(300, 100, 70), 70);
        let mut t = Tranches { senior: Fp::from_int(50), junior: Fp::from_int(20) };
        t.apply_pnl(Fp::from_int(-30), 500, 0).unwrap();
        assert_eq!((t.junior, t.senior), (Fp::ZERO, Fp::from_int(40)), "junior absorbs first loss");
    }

}
