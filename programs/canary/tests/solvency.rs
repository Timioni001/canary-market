//! Property test: any sequence of buys, sells and time steps keeps the
//! complete-set identities, and every settlement outcome is fully covered by
//! the vault.

use canary::book::{Book, Outcome};
use canary_math::amm::Side;
use canary_math::Fp;
use proptest::prelude::*;

#[derive(Debug, Clone)]
enum Op {
    Buy(bool, u64),
    Sell(bool, u64),
    Wait(i64),
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        (any::<bool>(), 1u64..400_000_000).prop_map(|(y, s)| Op::Buy(y, s)),
        (any::<bool>(), 1u64..400_000_000).prop_map(|(y, s)| Op::Sell(y, s)),
        (1i64..400).prop_map(Op::Wait),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]
    #[test]
    fn vault_covers_every_outcome(
        l0 in 500i64..20_000,
        p in 0.01f64..0.95,
        ops in prop::collection::vec(op(), 1..60),
    ) {
        let (mut b, dep) = Book::open(Fp::from_int(l0), Fp::from_f64(p), 0, 3_600).unwrap();
        let (mut vault, mut ty, mut tn, mut t) = (dep, 0u64, 0u64, 0i64);
        for o in ops {
            match o {
                Op::Wait(d) => { t = (t + d).min(3_599); b.decay_to(t).unwrap(); }
                Op::Buy(yes, s) => {
                    let side = if yes { Side::Yes } else { Side::No };
                    if let Ok(f) = b.buy(side, s, u64::MAX) {
                        vault += f.collateral;
                        if yes { ty += s } else { tn += s }
                    }
                }
                Op::Sell(yes, s) => {
                    let held = if yes { ty } else { tn };
                    let s = s.min(held);
                    if s == 0 { continue; }
                    let side = if yes { Side::Yes } else { Side::No };
                    if let Ok(f) = b.sell(side, s, 0) {
                        vault -= f.collateral;
                        if yes { ty -= s } else { tn -= s }
                    }
                }
            }
            b.check(ty, tn).unwrap();
            prop_assert_eq!(canary::book::units_fp(vault).unwrap(), b.sets);
        }
        for outcome in [Outcome::Yes, Outcome::No, Outcome::Void] {
            let owed = canary::book::payout(outcome, Side::Yes, ty).unwrap()
                + canary::book::payout(outcome, Side::No, tn).unwrap()
                + b.lp_payout(outcome).unwrap();
            prop_assert!(owed <= vault);
        }
    }
}
