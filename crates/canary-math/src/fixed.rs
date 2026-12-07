//! Signed fixed-point number with 12 decimal places, backed by `i128`.
//!
//! Every operation is checked and returns [`MathError`] instead of panicking, so
//! instruction handlers can bubble errors up on user input. Rounding direction is
//! explicit where it matters for solvency: `mul_down`/`div_down` round toward
//! negative infinity, `mul_up`/`div_up` toward positive infinity. The protocol
//! rounds payouts down and charges up.

use core::cmp::Ordering;
use core::fmt;

use crate::MathError;

/// Raw units per 1.0.
pub const SCALE: i128 = 1_000_000_000_000;
const SCALE_U: u128 = SCALE as u128;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Fp(pub i128);

pub type MResult<T> = Result<T, MathError>;

impl fmt::Debug for Fp {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let sign = if self.0 < 0 { "-" } else { "" };
        let a = self.0.unsigned_abs();
        write!(f, "{}{}.{:012}", sign, a / SCALE_U, a % SCALE_U)
    }
}

impl fmt::Display for Fp {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Debug::fmt(self, f)
    }
}

impl Fp {
    pub const ZERO: Fp = Fp(0);
    pub const ONE: Fp = Fp(SCALE);
    pub const HALF: Fp = Fp(SCALE / 2);
    pub const TWO: Fp = Fp(2 * SCALE);
    pub const MAX: Fp = Fp(i128::MAX);
    /// ln(2)
    pub const LN2: Fp = Fp(693_147_180_560);
    /// 1 / sqrt(2*pi)
    pub const INV_SQRT_2PI: Fp = Fp(398_942_280_401);

    pub const fn raw(self) -> i128 {
        self.0
    }

    pub const fn from_raw(raw: i128) -> Fp {
        Fp(raw)
    }

    pub fn from_int(v: i64) -> Fp {
        // i64 * 1e12 always fits in i128.
        Fp(v as i128 * SCALE)
    }

    pub fn from_u64(v: u64) -> Fp {
        Fp(v as i128 * SCALE)
    }

    /// `num / den` as a fixed-point number, rounded down.
    pub fn from_ratio(num: i128, den: i128) -> MResult<Fp> {
        if den == 0 {
            return Err(MathError::DivByZero);
        }
        let n = mul_i128(num, SCALE).ok_or(MathError::Overflow)?;
        Ok(Fp(floor_div(n, den)))
    }

    /// Basis points to a fraction: 250 bps -> 0.025.
    pub fn from_bps(bps: i64) -> Fp {
        Fp(bps as i128 * (SCALE / 10_000))
    }

    /// Convert to basis points, rounded toward negative infinity.
    pub fn to_bps(self) -> i64 {
        floor_div(self.0, SCALE / 10_000) as i64
    }

    /// Convert from an integer amount with `decimals` decimals (token amounts).
    pub fn from_units(amount: u64, decimals: u32) -> MResult<Fp> {
        let pow = 10i128.checked_pow(decimals).ok_or(MathError::Overflow)?;
        Fp::from_ratio(amount as i128, pow)
    }

    /// Convert to an integer amount with `decimals` decimals, rounded down.
    pub fn to_units_down(self, decimals: u32) -> MResult<u64> {
        if self.0 < 0 {
            return Err(MathError::Negative);
        }
        let pow = 10i128.checked_pow(decimals).ok_or(MathError::Overflow)?;
        let v = self.0.checked_mul(pow).ok_or(MathError::Overflow)? / SCALE;
        u64::try_from(v).map_err(|_| MathError::Overflow)
    }

    /// Convert to an integer amount with `decimals` decimals, rounded up.
    pub fn to_units_up(self, decimals: u32) -> MResult<u64> {
        if self.0 < 0 {
            return Err(MathError::Negative);
        }
        let pow = 10i128.checked_pow(decimals).ok_or(MathError::Overflow)?;
        let n = self.0.checked_mul(pow).ok_or(MathError::Overflow)?;
        let v = ceil_div(n, SCALE);
        u64::try_from(v).map_err(|_| MathError::Overflow)
    }

    /// Lossy conversion for display and simulation output only. Never used in
    /// protocol paths.
    pub fn to_f64(self) -> f64 {
        self.0 as f64 / SCALE as f64
    }

    /// Lossy conversion for tests, config parsing and simulation only.
    pub fn from_f64(v: f64) -> Fp {
        Fp((v * SCALE as f64).round() as i128)
    }

    pub fn is_neg(self) -> bool {
        self.0 < 0
    }

    pub fn is_zero(self) -> bool {
        self.0 == 0
    }

    pub fn abs(self) -> MResult<Fp> {
        self.0.checked_abs().map(Fp).ok_or(MathError::Overflow)
    }

    pub fn neg(self) -> MResult<Fp> {
        self.0.checked_neg().map(Fp).ok_or(MathError::Overflow)
    }

    pub fn add(self, o: Fp) -> MResult<Fp> {
        self.0.checked_add(o.0).map(Fp).ok_or(MathError::Overflow)
    }

    pub fn sub(self, o: Fp) -> MResult<Fp> {
        self.0.checked_sub(o.0).map(Fp).ok_or(MathError::Overflow)
    }

    /// Saturating subtraction clamped at zero, for quantities that cannot go negative.
    pub fn sub_floor0(self, o: Fp) -> MResult<Fp> {
        Ok(self.sub(o)?.max(Fp::ZERO))
    }

    pub fn mul_down(self, o: Fp) -> MResult<Fp> {
        let p = mul_i128(self.0, o.0).ok_or(MathError::Overflow)?;
        Ok(Fp(floor_div(p, SCALE)))
    }

    pub fn mul_up(self, o: Fp) -> MResult<Fp> {
        let p = mul_i128(self.0, o.0).ok_or(MathError::Overflow)?;
        Ok(Fp(ceil_div(p, SCALE)))
    }

    pub fn div_down(self, o: Fp) -> MResult<Fp> {
        if o.0 == 0 {
            return Err(MathError::DivByZero);
        }
        let n = mul_i128(self.0, SCALE).ok_or(MathError::Overflow)?;
        Ok(Fp(floor_div(n, o.0)))
    }

    pub fn div_up(self, o: Fp) -> MResult<Fp> {
        if o.0 == 0 {
            return Err(MathError::DivByZero);
        }
        let n = mul_i128(self.0, SCALE).ok_or(MathError::Overflow)?;
        Ok(Fp(ceil_div(n, o.0)))
    }

    pub fn mul_int(self, k: i128) -> MResult<Fp> {
        mul_i128(self.0, k).map(Fp).ok_or(MathError::Overflow)
    }

    pub fn div_int(self, k: i128) -> MResult<Fp> {
        if k == 0 {
            return Err(MathError::DivByZero);
        }
        Ok(Fp(floor_div(self.0, k)))
    }

    pub fn min(self, o: Fp) -> Fp {
        if self <= o {
            self
        } else {
            o
        }
    }

    pub fn max(self, o: Fp) -> Fp {
        if self >= o {
            self
        } else {
            o
        }
    }

    pub fn clamp(self, lo: Fp, hi: Fp) -> Fp {
        self.max(lo).min(hi)
    }

    /// Square root, rounded down. Errors on negative input.
    pub fn sqrt(self) -> MResult<Fp> {
        if self.0 < 0 {
            return Err(MathError::Negative);
        }
        let n = (self.0 as u128).checked_mul(SCALE_U).ok_or(MathError::Overflow)?;
        Ok(Fp(isqrt(n) as i128))
    }

    /// e^x. Returns zero for x < -40 (below fixed-point resolution) and errors
    /// above 55 (would overflow).
    pub fn exp(self) -> MResult<Fp> {
        if self.0 < -40 * SCALE {
            return Ok(Fp::ZERO);
        }
        if self.0 > 55 * SCALE {
            return Err(MathError::Overflow);
        }
        // x = k*ln2 + r with |r| <= ln2/2
        let k = round_div(self.0, Fp::LN2.0);
        let r = Fp(self.0 - k * Fp::LN2.0);
        // Taylor series for e^r, |r| <= 0.347
        let mut term = Fp::ONE;
        let mut sum = Fp::ONE;
        for i in 1..=18i128 {
            term = term.mul_down(r)?.div_int(i)?;
            if term.0 == 0 {
                break;
            }
            sum = sum.add(term)?;
        }
        if k >= 0 {
            let shifted = sum.0.checked_shl(k as u32).ok_or(MathError::Overflow)?;
            if shifted >> k != sum.0 {
                return Err(MathError::Overflow);
            }
            Ok(Fp(shifted))
        } else {
            let sh = (-k) as u32;
            if sh >= 127 {
                return Ok(Fp::ZERO);
            }
            Ok(Fp(sum.0 >> sh))
        }
    }

    /// Natural log. Errors for x <= 0.
    pub fn ln(self) -> MResult<Fp> {
        if self.0 <= 0 {
            return Err(MathError::Domain);
        }
        // Normalize x = m * 2^k with m in [1, 2).
        let mut m = self.0;
        let mut k: i128 = 0;
        while m >= 2 * SCALE {
            m >>= 1;
            k += 1;
        }
        while m < SCALE {
            m <<= 1;
            k -= 1;
        }
        // ln(m) = 2 * atanh(z), z = (m-1)/(m+1) in [0, 1/3)
        let m = Fp(m);
        let z = m.sub(Fp::ONE)?.div_down(m.add(Fp::ONE)?)?;
        let z2 = z.mul_down(z)?;
        let mut pow = z;
        let mut sum = z;
        let mut n = 3i128;
        loop {
            pow = pow.mul_down(z2)?;
            let t = pow.div_int(n)?;
            if t.0 == 0 {
                break;
            }
            sum = sum.add(t)?;
            n += 2;
            if n > 80 {
                break;
            }
        }
        sum.mul_int(2)?.add(Fp::LN2.mul_int(k)?)
    }

    /// x^y for x > 0 via exp(y ln x).
    pub fn pow(self, y: Fp) -> MResult<Fp> {
        if self.0 == 0 {
            return if y.0 > 0 { Ok(Fp::ZERO) } else { Err(MathError::Domain) };
        }
        self.ln()?.mul_down(y)?.exp()
    }

    /// Linear interpolation a + (b - a) * t, t in [0, 1].
    pub fn lerp(a: Fp, b: Fp, t: Fp) -> MResult<Fp> {
        let t = t.clamp(Fp::ZERO, Fp::ONE);
        a.add(b.sub(a)?.mul_down(t)?)
    }

    pub fn cmp_abs(self, o: Fp) -> Ordering {
        self.0.unsigned_abs().cmp(&o.0.unsigned_abs())
    }
}

/// `a * b`, or `None` on overflow, as `checked_mul`. When both operands fit
/// in 64 bits the product cannot overflow, so this skips the overflow-checked
/// 128-bit multiply, which is a long software routine on SBF.
#[inline]
pub fn mul_i128(a: i128, b: i128) -> Option<i128> {
    if let (Ok(x), Ok(y)) = (i64::try_from(a), i64::try_from(b)) {
        return Some(x as i128 * y as i128);
    }
    a.checked_mul(b)
}

/// Floor division for signed integers.
pub fn floor_div(a: i128, b: i128) -> i128 {
    let (q, r) = div_rem(a, b);
    if r != 0 && ((a < 0) != (b < 0)) {
        q - 1
    } else {
        q
    }
}

/// Ceiling division for signed integers.
pub fn ceil_div(a: i128, b: i128) -> i128 {
    let (q, r) = div_rem(a, b);
    if r != 0 && ((a < 0) == (b < 0)) {
        q + 1
    } else {
        q
    }
}

/// Truncating quotient and remainder, as `a / b` and `a % b`. On SBF a
/// 128-bit division is a long software loop, so this takes the native
/// 64-bit path when both operands fit, divides by [`SCALE`] with a shift and
/// 32-bit long division, and otherwise does one 128-bit division instead of
/// two. The results are exactly those of `/` and `%`.
#[inline]
pub fn div_rem(a: i128, b: i128) -> (i128, i128) {
    if let (Ok(x), Ok(y)) = (i64::try_from(a), i64::try_from(b)) {
        if !(x == i64::MIN && y == -1) {
            return ((x / y) as i128, (x % y) as i128);
        }
    }
    if b == SCALE {
        let (q, r) = div_rem_scale(a.unsigned_abs());
        let (q, r) = (q as i128, r as i128);
        return if a < 0 { (-q, -r) } else { (q, r) };
    }
    let q = a / b;
    (q, a - q * b)
}

/// `n / 10^12` and `n % 10^12`: shift out 2^12, then divide by 5^12
/// (under 2^28) one 32-bit limb at a time so every step fits in a u64.
fn div_rem_scale(n: u128) -> (u128, u128) {
    const FIVE12: u64 = 244_140_625;
    let low = (n & 0xfff) as u64;
    let m = n >> 12;
    let mut q: u128 = 0;
    let mut rem: u64 = 0;
    for shift in [96u32, 64, 32, 0] {
        let cur = (rem << 32) | ((m >> shift) as u64 & 0xffff_ffff);
        q |= ((cur / FIVE12) as u128) << shift;
        rem = cur % FIVE12;
    }
    (q, ((rem as u128) << 12) | low as u128)
}

fn round_div(a: i128, b: i128) -> i128 {
    let q = floor_div(a, b);
    let r = a - q * b;
    if 2 * r.abs() >= b.abs() {
        q + 1
    } else {
        q
    }
}

/// Integer square root (floor).
pub fn isqrt(n: u128) -> u128 {
    if n < 2 {
        return n;
    }
    let mut x = 1u128 << ((128 - n.leading_zeros()).div_ceil(2));
    loop {
        let y = (x + n / x) >> 1;
        if y >= x {
            break;
        }
        x = y;
    }
    while x * x > n {
        x -= 1;
    }
    x
}

#[cfg(test)]
mod tests {
    use super::*;

    use proptest::prelude::*;

    fn slow(a: i128, b: i128) -> (i128, i128) {
        (a / b, a % b)
    }

    #[test]
    fn div_rem_edges() {
        for (a, b) in [
            (0, 7), (7, -2), (-7, 2), (-7, -2), (i64::MIN as i128, -1), (i64::MAX as i128 + 1, 3),
            (i128::MAX, SCALE), (i128::MIN + 1, SCALE), (-SCALE, SCALE), (SCALE - 1, SCALE), (-(SCALE + 1), SCALE),
            (i128::MAX, 1), (i128::MIN, 1), (12_345_678_901_234_567_890_123_456, -987_654_321_987),
        ] {
            assert_eq!(div_rem(a, b), slow(a, b), "{a} / {b}");
        }
    }

    proptest! {
        #[test]
        fn mul_i128_matches_checked_mul(a in any::<i128>(), b in any::<i128>(), x in any::<i64>(), y in any::<i64>()) {
            prop_assert_eq!(mul_i128(a, b), a.checked_mul(b));
            prop_assert_eq!(mul_i128(x as i128, y as i128), (x as i128).checked_mul(y as i128));
            prop_assert_eq!(mul_i128(x as i128, b), (x as i128).checked_mul(b));
        }

        #[test]
        fn div_rem_matches_native(a in any::<i128>(), b in any::<i128>().prop_filter("nonzero", |b| *b != 0)) {
            prop_assume!(!(a == i128::MIN && b == -1));
            prop_assert_eq!(div_rem(a, b), slow(a, b));
        }

        #[test]
        fn div_rem_by_scale_matches_native(a in any::<i128>()) {
            prop_assert_eq!(div_rem(a, SCALE), slow(a, SCALE));
        }

        #[test]
        fn div_rem_small_matches_native(a in any::<i64>(), b in any::<i64>().prop_filter("nonzero", |b| *b != 0)) {
            prop_assume!(!(a == i64::MIN && b == -1));
            prop_assert_eq!(div_rem(a as i128, b as i128), slow(a as i128, b as i128));
        }
    }

    fn close(a: Fp, b: f64, tol: f64) -> bool {
        (a.to_f64() - b).abs() <= tol * b.abs().max(1.0)
    }

    #[test]
    fn basic_ops() {
        let a = Fp::from_f64(1.5);
        let b = Fp::from_f64(-2.25);
        assert_eq!(a.add(b).unwrap(), Fp::from_f64(-0.75));
        assert_eq!(a.mul_down(b).unwrap(), Fp::from_f64(-3.375));
        assert_eq!(Fp::ONE.div_down(Fp::from_int(3)).unwrap().0, 333_333_333_333);
        assert_eq!(Fp::ONE.div_up(Fp::from_int(3)).unwrap().0, 333_333_333_334);
        assert_eq!(Fp::ONE.neg().unwrap().div_down(Fp::from_int(3)).unwrap().0, -333_333_333_334);
        assert!(Fp::ONE.div_down(Fp::ZERO).is_err());
        assert!(Fp::MAX.add(Fp::ONE).is_err());
        assert!(Fp::MAX.mul_down(Fp::TWO).is_err());
    }

    #[test]
    fn rounding_is_directional() {
        let a = Fp(7);
        let b = Fp(SCALE / 2 + 1);
        let d = a.mul_down(b).unwrap();
        let u = a.mul_up(b).unwrap();
        assert!(u.0 - d.0 <= 1 && u >= d);
    }

    #[test]
    fn bps_roundtrip() {
        assert_eq!(Fp::from_bps(250), Fp::from_f64(0.025));
        assert_eq!(Fp::from_f64(0.025).to_bps(), 250);
    }

    #[test]
    fn units() {
        let v = Fp::from_units(1_234_567, 6).unwrap();
        assert_eq!(v, Fp::from_f64(1.234567));
        assert_eq!(v.to_units_down(6).unwrap(), 1_234_567);
        assert_eq!(Fp(1).to_units_up(6).unwrap(), 1);
        assert_eq!(Fp(1).to_units_down(6).unwrap(), 0);
    }

    #[test]
    fn sqrt_exp_ln() {
        assert!(close(Fp::from_int(2).sqrt().unwrap(), 2f64.sqrt(), 1e-11));
        assert_eq!(Fp::from_int(9).sqrt().unwrap(), Fp::from_int(3));
        for x in [-30.0, -5.0, -1.0, -0.1, 0.0, 0.3, 1.0, 2.5, 10.0, 40.0] {
            assert!(close(Fp::from_f64(x).exp().unwrap(), f64::exp(x), 1e-9), "exp {x}");
        }
        for x in [1e-6, 0.01, 0.5, 1.0, 2.0, 3.7, 100.0, 1e9] {
            assert!(close(Fp::from_f64(x).ln().unwrap(), f64::ln(x), 1e-9), "ln {x}");
        }
        assert!(Fp::ZERO.ln().is_err());
        assert!(Fp::from_int(60).exp().is_err());
        assert_eq!(Fp::from_int(-50).exp().unwrap(), Fp::ZERO);
    }

    #[test]
    fn isqrt_exact() {
        for n in [0u128, 1, 2, 3, 4, 15, 16, 17, 1 << 100, u64::MAX as u128] {
            let r = isqrt(n);
            assert!(r * r <= n && (r + 1) * (r + 1) > n);
        }
    }
}
