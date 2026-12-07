//! Standard normal distribution in fixed point.
//!
//! `cdf` uses the Abramowitz and Stegun 26.2.17 rational approximation
//! (absolute error below 7.5e-8). The pm-AMM only needs the curve to be
//! internally consistent and monotone, which this approximation is over the
//! clamped domain |u| <= [`U_MAX`].

use crate::{Fp, MResult, MathError};

/// Domain clamp for the score variable. Phi(4.0) ~ 0.99997.
pub const U_MAX: Fp = Fp(4_000_000_000_000);

/// phi(u) = exp(-u^2 / 2) / sqrt(2 pi)
pub fn pdf(u: Fp) -> MResult<Fp> {
    let e = u.mul_down(u)?.div_int(2)?.neg()?.exp()?;
    e.mul_down(Fp::INV_SQRT_2PI)
}

/// Phi(u)
pub fn cdf(u: Fp) -> MResult<Fp> {
    Ok(cdf_pdf(u)?.0)
}

/// (Phi(u), phi(u)) with one `exp`: the tail of `cdf` already needs
/// phi(|u|), which equals phi(u). Same results as calling `cdf` and `pdf`.
pub fn cdf_pdf(u: Fp) -> MResult<(Fp, Fp)> {
    const P: Fp = Fp(231_641_900_000);
    const B1: Fp = Fp(319_381_530_000);
    const B2: Fp = Fp(-356_563_782_000);
    const B3: Fp = Fp(1_781_477_937_000);
    const B4: Fp = Fp(-1_821_255_978_000);
    const B5: Fp = Fp(1_330_274_429_000);
    let a = u.abs()?;
    let t = Fp::ONE.div_down(Fp::ONE.add(P.mul_down(a)?)?)?;
    // Horner: t*(b1 + t*(b2 + t*(b3 + t*(b4 + t*b5))))
    let mut poly = B5;
    for b in [B4, B3, B2, B1] {
        poly = b.add(t.mul_down(poly)?)?;
    }
    poly = poly.mul_down(t)?;
    let d = pdf(a)?;
    let tail = d.mul_down(poly)?;
    let upper = Fp::ONE.sub(tail)?.clamp(Fp::ZERO, Fp::ONE);
    let c = if u.is_neg() { Fp::ONE.sub(upper)? } else { upper };
    Ok((c, d))
}

/// `cdf(-U_MAX)` and `cdf(U_MAX)`, checked by a test.
const CDF_LO: Fp = Fp(31_686_034);
const CDF_HI: Fp = Fp(999_968_313_966);

/// Phi^-1(p) for p in (0, 1), via safeguarded Newton on `cdf`. Result is
/// clamped to [-U_MAX, U_MAX].
pub fn inv_cdf(p: Fp) -> MResult<Fp> {
    inv_cdf_from(p, Fp::ZERO)
}

/// Coarse Phi^-1 for probes that only need an approximate answer:
/// safeguarded Newton inside the bracket `[lo, hi]` (which must hold the
/// answer), starting at `u0`, stopping once `|cdf(u) - p| <= tol` or after
/// `max_steps` evaluations. Returns `(u, cdf(u), pdf(u))` at the point it
/// stopped, so the caller does not evaluate the curve there again.
pub fn inv_cdf_coarse(p: Fp, u0: Fp, mut lo: Fp, mut hi: Fp, tol: Fp, max_steps: u32) -> MResult<(Fp, Fp, Fp)> {
    if p <= Fp::ZERO || p >= Fp::ONE || lo > hi {
        return Err(MathError::Domain);
    }
    let mut u = if u0 > lo && u0 < hi { u0 } else { lo.add(hi)?.div_int(2)? };
    let mut steps = 0;
    loop {
        let (c, d) = cdf_pdf(u)?;
        steps += 1;
        let f = c.sub(p)?;
        if f.abs()? <= tol || steps >= max_steps {
            return Ok((u, c, d));
        }
        if f.is_neg() {
            lo = u;
        } else {
            hi = u;
        }
        let mut next = if d.raw() > 0 { u.sub(f.div_down(d)?)? } else { lo };
        if next <= lo || next >= hi {
            next = lo.add(hi)?.div_int(2)?;
        }
        if next == u {
            return Ok((u, c, d));
        }
        u = next;
    }
}

/// Phi^-1(p), with Newton started at `u0`. A start close to the answer (for
/// example the pool's current score when probing a nearby price) needs a
/// few steps instead of a dozen. The answer is the same to within the
/// solver's tolerance.
pub fn inv_cdf_from(p: Fp, u0: Fp) -> MResult<Fp> {
    if p <= Fp::ZERO || p >= Fp::ONE {
        return Err(MathError::Domain);
    }
    let (mut lo, mut hi) = (U_MAX.neg()?, U_MAX);
    if p <= CDF_LO {
        return Ok(lo);
    }
    if p >= CDF_HI {
        return Ok(hi);
    }
    let mut u = u0.clamp(lo, hi);
    for _ in 0..64 {
        let (c, d) = cdf_pdf(u)?;
        let f = c.sub(p)?;
        if f.abs()?.raw() <= 2 {
            return Ok(u);
        }
        if f.is_neg() {
            lo = u;
        } else {
            hi = u;
        }
        let mut next = if d.raw() > 0 { u.sub(f.div_down(d)?)? } else { lo };
        if next <= lo || next >= hi {
            next = lo.add(hi)?.div_int(2)?;
        }
        if next == u {
            return Ok(u);
        }
        u = next;
    }
    Ok(u)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Reference values of Phi from standard tables.
    const TABLE: &[(f64, f64)] = &[
        (-3.0, 0.001349898),
        (-1.96, 0.024997895),
        (-1.0, 0.158655254),
        (-0.5, 0.308537539),
        (0.0, 0.5),
        (0.5, 0.691462461),
        (1.0, 0.841344746),
        (1.645, 0.950015094),
        (2.326, 0.989990748),
        (3.0, 0.998650102),
    ];

    #[test]
    fn cdf_matches_table() {
        for &(u, p) in TABLE {
            let got = cdf(Fp::from_f64(u)).unwrap().to_f64();
            assert!((got - p).abs() < 2e-7, "Phi({u}) = {got}, want {p}");
        }
    }

    #[test]
    fn pdf_peak() {
        assert!((pdf(Fp::ZERO).unwrap().to_f64() - 0.398942280).abs() < 1e-9);
    }

    #[test]
    fn inverse_roundtrip() {
        for &(u, p) in TABLE {
            let got = inv_cdf(Fp::from_f64(p)).unwrap().to_f64();
            assert!((got - u).abs() < 5e-5, "inv({p}) = {got}, want {u}");
        }
        assert!(inv_cdf(Fp::ZERO).is_err());
        assert!(inv_cdf(Fp::ONE).is_err());
    }

    #[test]
    fn bounds_match_cdf_at_the_clamp() {
        let (lo, hi) = (cdf(U_MAX.neg().unwrap()).unwrap(), cdf(U_MAX).unwrap());
        assert_eq!(lo, CDF_LO);
        assert_eq!(hi, CDF_HI);
    }

    #[test]
    fn cdf_pdf_matches_the_separate_functions() {
        let mut u = Fp::from_f64(-4.5);
        while u <= Fp::from_f64(4.5) {
            assert_eq!(cdf_pdf(u).unwrap(), (cdf(u).unwrap(), pdf(u).unwrap()));
            u = u.add(Fp::from_f64(0.037)).unwrap();
        }
    }

    #[test]
    fn a_near_start_gives_the_same_inverse() {
        for p in [0.004, 0.01, 0.03, 0.08, 0.2, 0.5, 0.65, 0.9, 0.97, 0.995] {
            let p = Fp::from_f64(p);
            let a = inv_cdf(p).unwrap();
            for start in [-1.0, -0.2, 0.0, 0.3, 2.0] {
                let b = inv_cdf_from(p, a.add(Fp::from_f64(start * 0.1)).unwrap()).unwrap();
                assert!(a.sub(b).unwrap().abs().unwrap() <= Fp::from_f64(1e-6), "p {p}: {a} vs {b}");
            }
        }
    }

    #[test]
    fn cdf_monotone_on_grid() {
        let mut prev = Fp::ZERO;
        let mut u = U_MAX.neg().unwrap();
        while u <= U_MAX {
            let c = cdf(u).unwrap();
            assert!(c >= prev, "non-monotone at {u}");
            prev = c;
            u = u.add(Fp::from_f64(0.01)).unwrap();
        }
    }
}
