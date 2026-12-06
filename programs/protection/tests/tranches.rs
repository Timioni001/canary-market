//! Property test of the tranche waterfall and share accounting: tranche
//! values always sum to NAV (until both are wiped out), junior absorbs every
//! loss before senior, and no sequence of deposits and withdrawals pays out
//! more than the vault holds.

use canary_math::Fp;
use proptest::prelude::*;
use protection::logic::{shares_for_deposit, value_for_shares, Tranches};

#[derive(Debug, Clone)]
enum Op {
    Pnl(i64, i64),
    Deposit(bool, i64),
    Withdraw(bool, u8),
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        (-50_000i64..50_000, 0i64..86_400 * 30).prop_map(|(p, dt)| Op::Pnl(p, dt)),
        (any::<bool>(), 1i64..100_000).prop_map(|(s, a)| Op::Deposit(s, a)),
        (any::<bool>(), 1u8..=100).prop_map(|(s, pct)| Op::Withdraw(s, pct)),
    ]
}

proptest! {
    #[test]
    fn waterfall_conserves_nav(ops in prop::collection::vec(op(), 1..80)) {
        let mut t = Tranches { senior: Fp::from_int(100_000), junior: Fp::from_int(20_000) };
        let (mut ss, mut js) = (Fp::from_int(100_000), Fp::from_int(20_000));
        let mut nav = Fp::from_int(120_000);
        for o in ops {
            match o {
                Op::Pnl(p, dt) => {
                    let pnl = Fp::from_int(p).max(nav.neg().unwrap());
                    let junior_before = t.junior;
                    let senior_before = t.senior;
                    t.apply_pnl(pnl, 500, dt).unwrap();
                    nav = nav.add(pnl).unwrap();
                    if pnl.is_neg() && t.senior < senior_before {
                        prop_assert!(t.junior.is_zero(), "senior hit while junior had {:?}", junior_before);
                    }
                }
                Op::Deposit(senior, a) => {
                    let amt = Fp::from_int(a);
                    if senior {
                        let s = shares_for_deposit(amt, t.senior, ss).unwrap();
                        t.senior = t.senior.add(amt).unwrap(); ss = ss.add(s).unwrap();
                    } else {
                        let s = shares_for_deposit(amt, t.junior, js).unwrap();
                        t.junior = t.junior.add(amt).unwrap(); js = js.add(s).unwrap();
                    }
                    nav = nav.add(amt).unwrap();
                }
                Op::Withdraw(senior, pct) => {
                    let (v, sh) = if senior { (t.senior, ss) } else { (t.junior, js) };
                    if sh.raw() <= 0 { continue; }
                    let burn = sh.mul_down(Fp::from_ratio(pct as i128, 100).unwrap()).unwrap();
                    if burn.is_zero() { continue; }
                    let out = value_for_shares(burn, v, sh).unwrap();
                    prop_assert!(out <= nav, "pays more than the vault holds");
                    if senior { t.senior = t.senior.sub(out).unwrap(); ss = ss.sub(burn).unwrap(); }
                    else { t.junior = t.junior.sub(out).unwrap(); js = js.sub(burn).unwrap(); }
                    nav = nav.sub(out).unwrap();
                }
            }
            prop_assert!(!t.senior.is_neg() && !t.junior.is_neg());
            // Tranches sum to NAV except when losses exceed everything.
            prop_assert!(t.total().unwrap() >= nav.max(Fp::ZERO).sub(Fp(10)).unwrap() || nav.is_neg());
            prop_assert!(t.total().unwrap() <= nav.max(Fp::ZERO).add(Fp(10)).unwrap());
        }
    }
}
