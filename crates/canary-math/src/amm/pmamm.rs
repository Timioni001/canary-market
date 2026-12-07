//! pm-AMM: the uniform AMM for prediction markets (Moallemi and Robinson,
//! Paradigm, November 2024).
//!
//! The pool holds `x` YES and `y` NO reserves. With score variable
//! `u = (y - x) / L` the static invariant is
//!
//! ```text
//! (y - x) * Phi((y - x) / L) + L * phi((y - x) / L) - y = 0
//! ```
//!
//! and the YES price is `Phi(u)`. Solving the invariant for the reserves at a
//! given `u` gives the closed forms used here:
//!
//! ```text
//! y(u) = L * (u * Phi(u) + phi(u))
//! x(u) = L * (phi(u) - u * (1 - Phi(u)))  =  y(u) - L * u
//! ```
//!
//! Buying `s` YES shares moves `u` to `u + s / L` and costs `y(u') - y(u)`.
//! Selling `s` YES moves `u` to `u - s / L` and pays `y(u) - y(u')`. The NO side
//! is the mirror image using `x(u)`. All four directions are closed form.
//!
//! The dynamic variant scales liquidity with the square root of time left,
//! `L_t = L_0 * sqrt((T - t) / (T - t_0))`, which keeps LP loss-vs-rebalancing
//! uniform in time as the market approaches expiry. As `L_t` falls at constant
//! `u`, both reserves shrink and the surplus is released to LPs via
//! [`PmAmm::decay_to`].
//!
//! This module is the curve math only. The canary program wraps it; see the
//! README for the status of integration with PREDICT's deployed program.

use super::{OutcomeAmm, Side, DEPTH_PROBE, P_MAX, P_MIN};
use crate::normal::{cdf, cdf_pdf, inv_cdf, inv_cdf_coarse, inv_cdf_from, U_MAX};
use crate::{Fp, MResult, MathError};

/// Liquidity never decays below this share of `l0`, so the curve stays
/// defined right up to the trading freeze before expiry.
pub const MIN_LIQUIDITY_SHARE: Fp = Fp(20_000_000_000); // 2%

/// Rounding margin per unit of liquidity, charged on buys and withheld on
/// sells. The normal cdf is accurate to about 1e-12 per evaluation; scaled by
/// `L` that noise could otherwise make a round trip profitable by a few raw
/// units. 8e-12 * L is about 4e-8 collateral on a 5,000-liquidity pool.
pub const ROUNDING_MARGIN: Fp = Fp(8);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct PmAmm {
    /// Liquidity at the start of the window.
    pub l0: Fp,
    /// Current score variable. Price of YES is Phi(u).
    pub u: Fp,
    /// YES reserve actually held by the pool.
    pub x: Fp,
    /// NO reserve actually held by the pool.
    pub y: Fp,
    pub t_start: i64,
    pub t_end: i64,
    pub now: i64,
}

/// `(x(u) / L, y(u) / L)` from one `exp`. Same values as [`x_unit`] and [`y_unit`].
pub fn units(u: Fp) -> MResult<(Fp, Fp)> {
    let (c, d) = cdf_pdf(u)?;
    let y = u.mul_down(c)?.add(d)?;
    Ok((y.sub(u)?, y))
}

/// `y(u) / L`
pub fn y_unit(u: Fp) -> MResult<Fp> {
    Ok(units(u)?.1)
}

/// `x(u) / L`
pub fn x_unit(u: Fp) -> MResult<Fp> {
    Ok(units(u)?.0)
}

/// Price tolerance of the depth probes: 1e-4 against a 0.05 probe, so depth
/// is within about 0.2%. Depth only weights canary odds in the risk score.
pub const DEPTH_TOL: Fp = Fp(100_000_000);

/// Newton start for the score at YES price `target`, one first-order step
/// from the current score `u` where the price is `c` and the density `d`.
fn near(u: Fp, c: Fp, d: Fp, target: Fp) -> MResult<Fp> {
    if d.raw() <= 0 {
        return Ok(u);
    }
    u.add(target.sub(c)?.div_down(d)?)
}

impl PmAmm {
    /// Create a pool at `price` with starting liquidity `l0`. Returns the pool
    /// and the collateral the LP must deposit, which is `max(x, y)` rounded up;
    /// the LP also receives `|x - y|` of the surplus side as outcome tokens.
    pub fn new(l0: Fp, price: Fp, t_start: i64, t_end: i64) -> MResult<(PmAmm, Fp)> {
        if l0.raw() <= 0 || t_end <= t_start || price < P_MIN || price > P_MAX {
            return Err(MathError::InvalidInput);
        }
        let u = inv_cdf(price)?;
        let (xu, yu) = units(u)?;
        let x = l0.mul_up(xu)?;
        let y = l0.mul_up(yu)?;
        let deposit = x.max(y);
        Ok((PmAmm { l0, u, x, y, t_start, t_end, now: t_start }, deposit))
    }

    /// Effective liquidity at the pool's current time.
    pub fn liquidity(&self) -> MResult<Fp> {
        self.liquidity_at(self.now)
    }

    pub fn liquidity_at(&self, t: i64) -> MResult<Fp> {
        let total = (self.t_end - self.t_start) as i128;
        let left = (self.t_end - t.clamp(self.t_start, self.t_end)) as i128;
        let frac = Fp::from_ratio(left, total)?.sqrt()?.max(MIN_LIQUIDITY_SHARE);
        self.l0.mul_down(frac)
    }

    /// Reserves the curve requires at score `u` with liquidity `l`, rounded up.
    pub fn required(l: Fp, u: Fp) -> MResult<(Fp, Fp)> {
        let (xu, yu) = units(u)?;
        Ok((l.mul_up(xu)?, l.mul_up(yu)?))
    }

    /// Advance time. Liquidity shrinks with sqrt(time left); the pool keeps
    /// what the curve requires and releases the rest. Returns released
    /// (YES, NO) reserves for the LPs.
    pub fn decay_to(&mut self, t: i64) -> MResult<(Fp, Fp)> {
        if t <= self.now {
            return Ok((Fp::ZERO, Fp::ZERO));
        }
        self.now = t.min(self.t_end);
        let (rx, ry) = Self::required(self.liquidity()?, self.u)?;
        let rel_x = self.x.sub_floor0(rx)?;
        let rel_y = self.y.sub_floor0(ry)?;
        self.x = self.x.sub(rel_x)?;
        self.y = self.y.sub(rel_y)?;
        Ok((rel_x, rel_y))
    }

    fn target_u(&self, side: Side, shares: Fp, buy: bool) -> MResult<Fp> {
        if shares.is_neg() {
            return Err(MathError::InvalidInput);
        }
        // Round the score step in the pool's favor: buys move u further
        // (trader pays more), sells move it less (trader receives less and the
        // pool keeps at least the reserves the curve requires).
        let l = self.liquidity()?;
        let du = if buy { shares.div_up(l)? } else { shares.div_down(l)? };
        // Buying YES or selling NO raises u.
        let up = matches!((side, buy), (Side::Yes, true) | (Side::No, false));
        let u = if up { self.u.add(du)? } else { self.u.sub(du)? };
        if u.abs()? > U_MAX {
            return Err(MathError::InsufficientLiquidity);
        }
        let p = cdf(u)?;
        if p < P_MIN || p > P_MAX {
            return Err(MathError::InsufficientLiquidity);
        }
        Ok(u)
    }

    /// Check the pool still holds what the curve requires. Used after every
    /// state change and by the fuzz targets.
    pub fn is_solvent(&self) -> MResult<bool> {
        let l = self.liquidity()?;
        let (xu, yu) = units(self.u)?;
        let (rx, ry) = (l.mul_down(xu)?, l.mul_down(yu)?);
        // Allow a few raw units of slack for the directional rounding of the
        // required reserve itself.
        Ok(self.x.raw() + 4 >= rx.raw() && self.y.raw() + 4 >= ry.raw())
    }
}

impl super::PoolCurve for PmAmm {
    fn reserves(&self) -> (Fp, Fp) {
        (self.x, self.y)
    }
    fn liquidity(&self) -> MResult<Fp> {
        PmAmm::liquidity(self)
    }
    fn decay_to(&mut self, t: i64) -> MResult<(Fp, Fp)> {
        PmAmm::decay_to(self, t)
    }
}

impl OutcomeAmm for PmAmm {
    fn price(&self, side: Side) -> MResult<Fp> {
        let p = cdf(self.u)?;
        match side {
            Side::Yes => Ok(p),
            Side::No => Fp::ONE.sub(p),
        }
    }

    fn quote_buy(&self, side: Side, shares: Fp) -> MResult<Fp> {
        let l = self.liquidity()?;
        let u1 = self.target_u(side, shares, true)?;
        // Buying YES: collateral c mints c pairs, the c NO go into the pool and
        // the trader takes s YES (c from the mint, s - c from the pool).
        let f = match side {
            Side::Yes => y_unit,
            Side::No => x_unit,
        };
        let c = l.mul_up(f(u1)?.sub(f(self.u)?)?)?.add(l.mul_up(ROUNDING_MARGIN)?)?;
        if c > shares {
            return Err(MathError::InsufficientLiquidity);
        }
        Ok(c.max(Fp::ZERO))
    }

    fn quote_sell(&self, side: Side, shares: Fp) -> MResult<Fp> {
        let l = self.liquidity()?;
        let u1 = self.target_u(side, shares, false)?;
        let f = match side {
            Side::Yes => y_unit,
            Side::No => x_unit,
        };
        let k = l.mul_down(f(self.u)?.sub(f(u1)?)?)?.sub(l.mul_up(ROUNDING_MARGIN)?)?;
        Ok(k.clamp(Fp::ZERO, shares))
    }

    fn buy(&mut self, side: Side, shares: Fp) -> MResult<Fp> {
        let c = self.quote_buy(side, shares)?;
        let u1 = self.target_u(side, shares, true)?;
        let from_pool = shares.sub(c)?;
        match side {
            Side::Yes => {
                self.x = self.x.sub(from_pool)?;
                self.y = self.y.add(c)?;
            }
            Side::No => {
                self.y = self.y.sub(from_pool)?;
                self.x = self.x.add(c)?;
            }
        }
        if self.x.is_neg() || self.y.is_neg() {
            return Err(MathError::InsufficientLiquidity);
        }
        self.u = u1;
        Ok(c)
    }

    fn sell(&mut self, side: Side, shares: Fp) -> MResult<Fp> {
        let k = self.quote_sell(side, shares)?;
        let u1 = self.target_u(side, shares, false)?;
        // Trader puts s shares in; the pool returns k of the other side so the
        // trader can burn k pairs for k collateral.
        let into_pool = shares.sub(k)?;
        match side {
            Side::Yes => {
                self.x = self.x.add(into_pool)?;
                self.y = self.y.sub(k)?;
            }
            Side::No => {
                self.y = self.y.add(into_pool)?;
                self.x = self.x.sub(k)?;
            }
        }
        if self.x.is_neg() || self.y.is_neg() {
            return Err(MathError::InsufficientLiquidity);
        }
        self.u = u1;
        Ok(k)
    }

    fn cost_to_price(&self, side: Side, target: Fp) -> MResult<Fp> {
        let target = target.clamp(P_MIN, P_MAX);
        if self.price(side)? >= target {
            return Ok(Fp::ZERO);
        }
        let l = self.liquidity()?;
        let (u1, f): (Fp, fn(Fp) -> MResult<Fp>) = match side {
            Side::Yes => (inv_cdf_from(target, self.u)?, y_unit),
            Side::No => (inv_cdf_from(Fp::ONE.sub(target)?, self.u)?, x_unit),
        };
        l.mul_up(f(u1)?.sub(f(self.u)?)?.abs()?)
    }

    fn depth(&self) -> MResult<Fp> {
        Ok(self.price_depth()?.1)
    }

    /// The trait's depth (the cheaper of pushing YES up and NO up by
    /// [`DEPTH_PROBE`]) with both probes solved from the pool's own score to
    /// [`DEPTH_TOL`], reusing the last curve evaluation. Usually five to
    /// seven `exp` calls, so a risk update can read a whole canary grid in
    /// one transaction.
    fn price_depth(&self) -> MResult<(Fp, Fp)> {
        let l = self.liquidity()?;
        let (c, d) = cdf_pdf(self.u)?;
        let y0 = self.u.mul_down(c)?.add(d)?;
        let x0 = y0.sub(self.u)?;
        let probe = |target: Fp| -> MResult<(Fp, Fp)> {
            let (lo, hi) = if target > c { (self.u, U_MAX) } else { (U_MAX.neg()?, self.u) };
            let (u1, c1, d1) = inv_cdf_coarse(target, near(self.u, c, d, target)?, lo, hi, DEPTH_TOL, 12)?;
            Ok((u1, u1.mul_down(c1)?.add(d1)?))
        };
        let up = c.add(DEPTH_PROBE)?.min(P_MAX).max(P_MIN);
        let a = if c >= up { Fp::ZERO } else { l.mul_up(probe(up)?.1.sub(y0)?.abs()?)? };
        let no = Fp::ONE.sub(c)?;
        let dn = no.add(DEPTH_PROBE)?.min(P_MAX).max(P_MIN);
        let b = if no >= dn {
            Fp::ZERO
        } else {
            let (u1, y1) = probe(Fp::ONE.sub(dn)?)?;
            l.mul_up(y1.sub(u1)?.sub(x0)?.abs()?)?
        };
        Ok((c, a.min(b)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pool(p: f64) -> PmAmm {
        PmAmm::new(Fp::from_int(1_000), Fp::from_f64(p), 0, 3_600).unwrap().0
    }

    #[test]
    fn invariant_holds_at_creation() {
        for p in [0.01, 0.1, 0.5, 0.8, 0.99] {
            let a = pool(p);
            let l = a.liquidity().unwrap();
            let u = a.y.sub(a.x).unwrap().div_down(l).unwrap();
            let lhs = a
                .y
                .sub(a.x)
                .unwrap()
                .mul_down(cdf(u).unwrap())
                .unwrap()
                .add(l.mul_down(crate::normal::pdf(u).unwrap()).unwrap())
                .unwrap()
                .sub(a.y)
                .unwrap();
            assert!(lhs.abs().unwrap().to_f64() < 1e-6, "invariant residual {lhs} at p={p}");
            assert!((a.price(Side::Yes).unwrap().to_f64() - p).abs() < 1e-6);
        }
    }

    #[test]
    fn half_price_reserves_symmetric() {
        let a = pool(0.5);
        assert!((a.x.to_f64() - a.y.to_f64()).abs() < 1e-6);
        // y(0) = L * phi(0)
        assert!((a.y.to_f64() - 1000.0 * 0.398942280).abs() < 1e-5);
    }

    #[test]
    fn buy_raises_price_and_costs_less_than_shares() {
        let mut a = pool(0.3);
        let p0 = a.price(Side::Yes).unwrap();
        let c = a.buy(Side::Yes, Fp::from_int(50)).unwrap();
        let p1 = a.price(Side::Yes).unwrap();
        assert!(p1 > p0);
        assert!(c > p0.mul_down(Fp::from_int(50)).unwrap(), "convex: cost above marginal");
        assert!(c < p1.mul_down(Fp::from_int(50)).unwrap());
        assert!(a.is_solvent().unwrap());
    }

    #[test]
    fn round_trip_never_profits() {
        for side in [Side::Yes, Side::No] {
            let mut a = pool(0.42);
            let s = Fp::from_int(123);
            let c = a.buy(side, s).unwrap();
            let k = a.sell(side, s).unwrap();
            assert!(k <= c, "round trip profit {c} -> {k}");
            assert!((a.price(Side::Yes).unwrap().to_f64() - 0.42).abs() < 1e-6);
            assert!(a.is_solvent().unwrap());
        }
    }

    #[test]
    fn prices_sum_to_one() {
        let a = pool(0.27);
        let s = a.price(Side::Yes).unwrap().add(a.price(Side::No).unwrap()).unwrap();
        assert_eq!(s, Fp::ONE);
    }

    #[test]
    fn cost_to_price_matches_buy() {
        let a = pool(0.2);
        let c = a.cost_to_price(Side::Yes, Fp::from_f64(0.35)).unwrap();
        let s = a.shares_for_collateral(Side::Yes, c).unwrap();
        let mut b = a;
        b.buy(Side::Yes, s).unwrap();
        assert!((b.price(Side::Yes).unwrap().to_f64() - 0.35).abs() < 1e-4);
    }

    #[test]
    fn decay_releases_reserves_and_keeps_price() {
        let mut a = pool(0.6);
        let p0 = a.price(Side::Yes).unwrap();
        let (rx, ry) = a.decay_to(2_700).unwrap();
        assert!(rx.raw() > 0 && ry.raw() > 0);
        assert_eq!(a.price(Side::Yes).unwrap(), p0);
        assert!((a.liquidity().unwrap().to_f64() - 500.0).abs() < 1e-6, "sqrt(1/4) of 1000");
        assert!(a.is_solvent().unwrap());
        // Same trade is more expensive in price impact with less liquidity.
        let fresh = pool(0.6);
        let s = Fp::from_int(20);
        let c_fresh = fresh.quote_buy(Side::Yes, s).unwrap();
        let c_late = a.quote_buy(Side::Yes, s).unwrap();
        assert!(c_late > c_fresh);
    }

    #[test]
    fn rejects_band_breaking_trades() {
        let a = pool(0.98);
        assert_eq!(a.quote_buy(Side::Yes, Fp::from_int(100_000)), Err(MathError::InsufficientLiquidity));
        assert!(PmAmm::new(Fp::ONE, Fp::ONE, 0, 10).is_err());
        assert!(PmAmm::new(Fp::ONE, Fp::HALF, 10, 10).is_err());
    }

    /// The trait's depth, written out with a cold solve from zero.
    fn depth_cold(a: &PmAmm) -> f64 {
        let p = a.price(Side::Yes).unwrap();
        let l = a.liquidity().unwrap();
        let up = p.add(DEPTH_PROBE).unwrap().min(P_MAX);
        let dn = Fp::ONE.sub(p).unwrap().add(DEPTH_PROBE).unwrap().min(P_MAX);
        let ya = l.mul_up(y_unit(inv_cdf(up).unwrap()).unwrap().sub(y_unit(a.u).unwrap()).unwrap().abs().unwrap()).unwrap();
        let xb = l.mul_up(x_unit(inv_cdf(Fp::ONE.sub(dn).unwrap()).unwrap()).unwrap().sub(x_unit(a.u).unwrap()).unwrap().abs().unwrap()).unwrap();
        ya.min(xb).to_f64()
    }

    #[test]
    fn fast_depth_matches_the_cold_solve() {
        for p in [0.002, 0.006, 0.01, 0.03, 0.06, 0.12, 0.3, 0.5, 0.7, 0.94, 0.97, 0.995] {
            let a = pool(p);
            let (fast, cold) = (a.depth().unwrap().to_f64(), depth_cold(&a));
            // DEPTH_TOL is 1e-4 in price against a 0.05 probe: within 0.5%.
            assert!((fast - cold).abs() <= 5e-3 * cold.max(1.0), "p {p}: {fast} vs {cold}");
        }
    }

    #[test]
    fn units_match_the_separate_functions() {
        for u in [-3.9, -1.2, -0.01, 0.0, 0.4, 2.5] {
            let u = Fp::from_f64(u);
            assert_eq!(units(u).unwrap(), (x_unit(u).unwrap(), y_unit(u).unwrap()));
            let y = u.mul_down(cdf(u).unwrap()).unwrap().add(crate::normal::pdf(u).unwrap()).unwrap();
            assert_eq!(y_unit(u).unwrap(), y);
        }
    }

    #[test]
    fn depth_scales_with_liquidity() {
        let a = pool(0.5);
        let b = PmAmm::new(Fp::from_int(4_000), Fp::HALF, 0, 3_600).unwrap().0;
        let (da, db) = (a.depth().unwrap().to_f64(), b.depth().unwrap().to_f64());
        assert!((db / da - 4.0).abs() < 1e-3);
    }
}
