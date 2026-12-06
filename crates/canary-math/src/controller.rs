//! The risk controller: turns the raw feed risk score into live market limits.
//!
//! Three layers stop short spikes from whipsawing traders:
//!
//! 1. **Smoothing.** An EMA on the score.
//! 2. **Hysteresis with confirmation.** Each state has an entry level and a
//!    lower exit level. A transition needs `confirm_up` (or the larger
//!    `confirm_down`) consecutive updates beyond the level.
//! 3. **Rate caps.** Each limit moves toward its target by at most a fixed
//!    step per window, and tightening steps are larger than loosening steps.
//!
//! Within a state, limits follow a curve: they interpolate continuously from
//! the state's `at_low` limits to its `at_high` limits as the smoothed score
//! crosses the state's band. The only discrete limit is `reduce_only`, which
//! switches on immediately when the market enters Halted.

use crate::{Fp, MResult, MathError};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
#[repr(u8)]
pub enum RiskState {
    #[default]
    Normal = 0,
    Elevated = 1,
    Critical = 2,
    Halted = 3,
}

impl RiskState {
    pub fn from_u8(v: u8) -> MResult<RiskState> {
        match v {
            0 => Ok(RiskState::Normal),
            1 => Ok(RiskState::Elevated),
            2 => Ok(RiskState::Critical),
            3 => Ok(RiskState::Halted),
            _ => Err(MathError::InvalidInput),
        }
    }

    fn idx(self) -> usize {
        self as usize
    }

    pub fn name(self) -> &'static str {
        match self {
            RiskState::Normal => "Normal",
            RiskState::Elevated => "Elevated",
            RiskState::Critical => "Critical",
            RiskState::Halted => "Halted",
        }
    }
}

/// Live limits written into the perp market.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Limits {
    pub max_leverage: Fp,
    /// Open interest cap in quote notional.
    pub oi_cap: Fp,
    /// Per-account notional cap.
    pub account_cap: Fp,
    /// Margin multiplier, >= 1.
    pub margin_mult: Fp,
    pub reduce_only: bool,
}

/// Which limit changed, for events.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
#[repr(u8)]
pub enum LimitField {
    MaxLeverage = 0,
    OiCap = 1,
    AccountCap = 2,
    MarginMult = 3,
    ReduceOnly = 4,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct LimitChange {
    pub field: LimitField,
    pub old: Fp,
    pub new: Fp,
    pub target: Fp,
}

/// Limits at the bottom and top of a state's score band.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct LimitCurve {
    pub at_low: Limits,
    pub at_high: Limits,
}

/// Max movement of each limit per window. `*_tighten` applies when the limit
/// moves in the safer direction, `*_loosen` otherwise.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct RateCaps {
    pub window_slots: u64,
    pub leverage_tighten: Fp,
    pub leverage_loosen: Fp,
    /// Fractions of the current value.
    pub cap_tighten_frac: Fp,
    pub cap_loosen_frac: Fp,
    pub mult_tighten: Fp,
    pub mult_loosen: Fp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct ControllerParams {
    /// EMA weight on the newest score.
    pub alpha: Fp,
    /// Smoothed score needed to enter Elevated, Critical, Halted.
    pub enter: [Fp; 3],
    /// Smoothed score below which the market leaves Elevated, Critical, Halted.
    pub exit: [Fp; 3],
    pub confirm_up: u16,
    pub confirm_down: u16,
    pub curves: [LimitCurve; 4],
    pub rates: RateCaps,
}

impl ControllerParams {
    pub fn validate(&self) -> MResult<()> {
        let ok_alpha = self.alpha > Fp::ZERO && self.alpha <= Fp::ONE;
        let ok_levels = (0..3).all(|k| self.exit[k] < self.enter[k] && self.enter[k] <= Fp::ONE)
            && self.enter.windows(2).all(|w| w[0] < w[1])
            && self.exit.windows(2).all(|w| w[0] < w[1]);
        let r = &self.rates;
        let ok_rates = r.window_slots > 0
            && r.leverage_tighten >= r.leverage_loosen
            && r.cap_tighten_frac >= r.cap_loosen_frac
            && r.mult_tighten >= r.mult_loosen
            && r.leverage_loosen.raw() > 0
            && r.cap_loosen_frac.raw() > 0
            && r.mult_loosen.raw() > 0;
        let ok_curves = self.curves.iter().all(|c| {
            c.at_low.max_leverage >= c.at_high.max_leverage
                && c.at_low.max_leverage >= Fp::ONE
                && c.at_high.max_leverage >= Fp::ONE
                && c.at_low.margin_mult >= Fp::ONE
                && c.at_high.margin_mult >= c.at_low.margin_mult
        });
        if ok_alpha && ok_levels && ok_rates && ok_curves && self.confirm_down >= self.confirm_up {
            Ok(())
        } else {
            Err(MathError::InvalidInput)
        }
    }

    /// Sensible defaults for a SOL-PERP-like market with 20x max leverage.
    pub fn default_perp(oi_cap: Fp, account_cap: Fp) -> ControllerParams {
        let lim = |lev: i64, oi: f64, acct: f64, mult: f64, ro: bool| Limits {
            max_leverage: Fp::from_int(lev),
            oi_cap: oi_cap.mul_down(Fp::from_f64(oi)).unwrap_or(Fp::ZERO),
            account_cap: account_cap.mul_down(Fp::from_f64(acct)).unwrap_or(Fp::ZERO),
            margin_mult: Fp::from_f64(mult),
            reduce_only: ro,
        };
        ControllerParams {
            alpha: Fp::from_f64(0.3),
            enter: [Fp::from_f64(0.25), Fp::from_f64(0.5), Fp::from_f64(0.8)],
            exit: [Fp::from_f64(0.18), Fp::from_f64(0.4), Fp::from_f64(0.65)],
            confirm_up: 2,
            confirm_down: 6,
            curves: [
                LimitCurve { at_low: lim(20, 1.0, 1.0, 1.0, false), at_high: lim(15, 0.9, 0.9, 1.0, false) },
                LimitCurve { at_low: lim(15, 0.9, 0.9, 1.0, false), at_high: lim(8, 0.6, 0.6, 1.25, false) },
                LimitCurve { at_low: lim(8, 0.6, 0.6, 1.25, false), at_high: lim(3, 0.3, 0.3, 1.75, false) },
                LimitCurve { at_low: lim(2, 0.25, 0.25, 2.0, true), at_high: lim(1, 0.1, 0.1, 2.5, true) },
            ],
            rates: RateCaps {
                window_slots: 10,
                leverage_tighten: Fp::from_int(4),
                leverage_loosen: Fp::from_int(1),
                cap_tighten_frac: Fp::from_f64(0.25),
                cap_loosen_frac: Fp::from_f64(0.05),
                mult_tighten: Fp::from_f64(0.25),
                mult_loosen: Fp::from_f64(0.05),
            },
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct ControllerState {
    pub ema: Fp,
    pub state: RiskState,
    /// State the controller is counting confirmations toward.
    pub pending: RiskState,
    pub pending_count: u16,
    pub limits: Limits,
    pub last_slot: u64,
    pub initialized: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct StepOutcome {
    pub from: RiskState,
    pub to: RiskState,
    pub target: Limits,
    pub changes: [Option<LimitChange>; 5],
}

impl StepOutcome {
    pub fn state_changed(&self) -> bool {
        self.from != self.to
    }

    pub fn changes(&self) -> impl Iterator<Item = &LimitChange> {
        self.changes.iter().flatten()
    }
}

fn band(p: &ControllerParams, s: RiskState) -> (Fp, Fp) {
    match s {
        RiskState::Normal => (Fp::ZERO, p.enter[0]),
        RiskState::Elevated => (p.enter[0], p.enter[1]),
        RiskState::Critical => (p.enter[1], p.enter[2]),
        RiskState::Halted => (p.enter[2], Fp::ONE),
    }
}

/// Limits the curve asks for at smoothed score `ema` in `state`.
pub fn target_limits(p: &ControllerParams, state: RiskState, ema: Fp) -> MResult<Limits> {
    let (lo, hi) = band(p, state);
    let t = if hi > lo { ema.sub(lo)?.div_down(hi.sub(lo)?)?.clamp(Fp::ZERO, Fp::ONE) } else { Fp::ONE };
    let c = &p.curves[state.idx()];
    Ok(Limits {
        max_leverage: Fp::lerp(c.at_low.max_leverage, c.at_high.max_leverage, t)?,
        oi_cap: Fp::lerp(c.at_low.oi_cap, c.at_high.oi_cap, t)?,
        account_cap: Fp::lerp(c.at_low.account_cap, c.at_high.account_cap, t)?,
        margin_mult: Fp::lerp(c.at_low.margin_mult, c.at_high.margin_mult, t)?,
        reduce_only: c.at_low.reduce_only || c.at_high.reduce_only,
    })
}

/// Move `cur` toward `target` by at most `tighten` (if `tighter` is the
/// direction of target) or `loosen` otherwise.
fn step_toward(cur: Fp, target: Fp, tighter_is_lower: bool, tighten: Fp, loosen: Fp) -> MResult<Fp> {
    if cur == target {
        return Ok(cur);
    }
    let going_lower = target < cur;
    let cap = if going_lower == tighter_is_lower { tighten } else { loosen };
    let diff = target.sub(cur)?;
    if diff.abs()? <= cap {
        Ok(target)
    } else if going_lower {
        cur.sub(cap)
    } else {
        cur.add(cap)
    }
}

impl ControllerState {
    pub fn new(p: &ControllerParams) -> MResult<ControllerState> {
        p.validate()?;
        Ok(ControllerState { limits: p.curves[0].at_low, initialized: true, ..Default::default() })
    }

    /// Feed a new raw score observed at `slot`. Permissionless callers can
    /// invoke this at most once per slot; repeated calls in a slot are no-ops.
    pub fn step(&mut self, raw_score: Fp, slot: u64, p: &ControllerParams) -> MResult<StepOutcome> {
        if !self.initialized {
            return Err(MathError::InvalidInput);
        }
        let raw = raw_score.clamp(Fp::ZERO, Fp::ONE);
        let from = self.state;
        if slot <= self.last_slot && self.last_slot != 0 {
            return Ok(StepOutcome { from, to: from, target: self.limits, changes: [None; 5] });
        }
        let elapsed = if self.last_slot == 0 { p.rates.window_slots } else { slot - self.last_slot };
        self.last_slot = slot;

        // 1. Smooth.
        self.ema = Fp::lerp(self.ema, raw, p.alpha)?;

        // 2. Hysteresis: which state does the smoothed score point to?
        let mut wanted = self.state;
        // Up: climb as far as entry levels allow.
        while wanted < RiskState::Halted && self.ema >= p.enter[wanted.idx()] {
            wanted = RiskState::from_u8(wanted as u8 + 1)?;
        }
        // Down: only below the exit level of the current state.
        if wanted == self.state {
            while wanted > RiskState::Normal && self.ema < p.exit[wanted.idx() - 1] {
                wanted = RiskState::from_u8(wanted as u8 - 1)?;
            }
        }
        if wanted == self.state {
            self.pending = self.state;
            self.pending_count = 0;
        } else {
            if self.pending == wanted {
                self.pending_count = self.pending_count.saturating_add(1);
            } else {
                self.pending = wanted;
                self.pending_count = 1;
            }
            let need = if wanted > self.state { p.confirm_up } else { p.confirm_down };
            if self.pending_count >= need {
                self.state = wanted;
                self.pending_count = 0;
            }
        }

        // 3. Rate-capped movement toward the curve.
        let target = target_limits(p, self.state, self.ema)?;
        let windows = Fp::from_ratio(elapsed.min(p.rates.window_slots) as i128, p.rates.window_slots as i128)?;
        let r = &p.rates;
        let old = self.limits;
        let mut new = old;
        new.max_leverage = step_toward(
            old.max_leverage,
            target.max_leverage,
            true,
            r.leverage_tighten.mul_down(windows)?,
            r.leverage_loosen.mul_down(windows)?,
        )?;
        let cap_step = |cur: Fp, tgt: Fp| -> MResult<Fp> {
            let base = cur.max(tgt);
            step_toward(
                cur,
                tgt,
                true,
                base.mul_down(r.cap_tighten_frac)?.mul_down(windows)?,
                base.mul_down(r.cap_loosen_frac)?.mul_down(windows)?,
            )
        };
        new.oi_cap = cap_step(old.oi_cap, target.oi_cap)?;
        new.account_cap = cap_step(old.account_cap, target.account_cap)?;
        new.margin_mult = step_toward(
            old.margin_mult,
            target.margin_mult,
            false,
            r.mult_tighten.mul_down(windows)?,
            r.mult_loosen.mul_down(windows)?,
        )?;
        // Reduce-only is a safety switch: on instantly, off only once the
        // state has confirmed its way out of Halted.
        new.reduce_only = target.reduce_only;
        self.limits = new;

        let mut changes = [None; 5];
        let fields = [
            (LimitField::MaxLeverage, old.max_leverage, new.max_leverage, target.max_leverage),
            (LimitField::OiCap, old.oi_cap, new.oi_cap, target.oi_cap),
            (LimitField::AccountCap, old.account_cap, new.account_cap, target.account_cap),
            (LimitField::MarginMult, old.margin_mult, new.margin_mult, target.margin_mult),
            (
                LimitField::ReduceOnly,
                Fp::from_int(old.reduce_only as i64),
                Fp::from_int(new.reduce_only as i64),
                Fp::from_int(target.reduce_only as i64),
            ),
        ];
        for (k, (field, o, n, t)) in fields.into_iter().enumerate() {
            if o != n {
                changes[k] = Some(LimitChange { field, old: o, new: n, target: t });
            }
        }
        Ok(StepOutcome { from, to: self.state, target, changes })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params() -> ControllerParams {
        ControllerParams::default_perp(Fp::from_int(10_000_000), Fp::from_int(1_000_000))
    }

    fn run(c: &mut ControllerState, p: &ControllerParams, scores: &[f64], start_slot: u64) -> Vec<StepOutcome> {
        scores
            .iter()
            .enumerate()
            .map(|(k, s)| c.step(Fp::from_f64(*s), start_slot + 10 * k as u64, p).unwrap())
            .collect()
    }

    #[test]
    fn defaults_validate() {
        params().validate().unwrap();
        let mut bad = params();
        bad.exit[1] = bad.enter[1];
        assert!(bad.validate().is_err());
        let mut bad = params();
        bad.rates.leverage_loosen = Fp::from_int(10);
        assert!(bad.validate().is_err(), "loosening must not be faster than tightening");
    }

    #[test]
    fn single_spike_does_not_change_state() {
        let p = params();
        let mut c = ControllerState::new(&p).unwrap();
        run(&mut c, &p, &[0.05, 0.05, 0.05], 10);
        let out = run(&mut c, &p, &[0.9, 0.05, 0.05, 0.05], 100);
        assert!(out.iter().all(|o| o.to == RiskState::Normal), "one spike must not escalate");
        assert!(c.limits.max_leverage >= Fp::from_int(15));
    }

    #[test]
    fn sustained_risk_escalates_step_by_step_and_tightens() {
        let p = params();
        let mut c = ControllerState::new(&p).unwrap();
        let out = run(&mut c, &p, &[0.95; 20], 10);
        let states: Vec<_> = out.iter().map(|o| o.to).collect();
        assert_eq!(*states.last().unwrap(), RiskState::Halted);
        // Leverage never drops more than the tighten cap per window.
        let mut prev = Fp::from_int(20);
        for o in &out {
            for ch in o.changes().filter(|c| c.field == LimitField::MaxLeverage) {
                assert!(prev.sub(ch.new).unwrap() <= p.rates.leverage_tighten);
                prev = ch.new;
            }
        }
        assert!(c.limits.reduce_only);
        assert!(c.limits.max_leverage <= Fp::from_int(2));
    }

    #[test]
    fn recovery_is_slower_than_escalation() {
        let p = params();
        let mut c = ControllerState::new(&p).unwrap();
        let up = run(&mut c, &p, &[0.95; 20], 10);
        let first_halt = up.iter().position(|o| o.to == RiskState::Halted).unwrap();
        let down = run(&mut c, &p, &[0.0; 80], 1_000);
        let first_normal = down.iter().position(|o| o.to == RiskState::Normal).unwrap();
        assert!(first_normal > first_halt, "loosening takes longer: up {first_halt}, down {first_normal}");
        // And leverage loosens by at most 1x per window.
        let mut prev = Fp::ZERO;
        for o in &down {
            for ch in o.changes().filter(|c| c.field == LimitField::MaxLeverage) {
                if ch.new > ch.old {
                    assert!(ch.new.sub(ch.old).unwrap() <= p.rates.leverage_loosen);
                }
                prev = ch.new;
            }
        }
        let _ = prev;
    }

    #[test]
    fn hysteresis_band_holds_state() {
        let p = params();
        let mut c = ControllerState::new(&p).unwrap();
        run(&mut c, &p, &[0.3; 12], 10);
        assert_eq!(c.state, RiskState::Elevated);
        // Smoothed score between exit (0.18) and enter (0.25): stays Elevated.
        run(&mut c, &p, &[0.21; 30], 500);
        assert_eq!(c.state, RiskState::Elevated);
    }

    #[test]
    fn limits_interpolate_within_state() {
        let p = params();
        let a = target_limits(&p, RiskState::Elevated, Fp::from_f64(0.25)).unwrap();
        let b = target_limits(&p, RiskState::Elevated, Fp::from_f64(0.375)).unwrap();
        let c = target_limits(&p, RiskState::Elevated, Fp::from_f64(0.5)).unwrap();
        assert_eq!(a.max_leverage, Fp::from_int(15));
        assert_eq!(b.max_leverage, Fp::from_f64(11.5));
        assert_eq!(c.max_leverage, Fp::from_int(8));
    }

    #[test]
    fn same_slot_is_noop() {
        let p = params();
        let mut c = ControllerState::new(&p).unwrap();
        c.step(Fp::from_f64(0.9), 50, &p).unwrap();
        let ema = c.ema;
        let o = c.step(Fp::from_f64(0.9), 50, &p).unwrap();
        assert_eq!(c.ema, ema);
        assert!(o.changes().next().is_none());
    }
}
