//! Property tests for the invariants the protocol relies on.

use canary_math::amm::lmsr::Lmsr;
use canary_math::amm::pmamm::PmAmm;
use canary_math::amm::{OutcomeAmm, Side};
use canary_math::controller::{ControllerParams, ControllerState, LimitField};
use canary_math::fixed::Fp;
use canary_math::hedge::{optimize, verify, Offer, Scenario};
use canary_math::surface::{feed_risk_score, FeedSignals, ScoreParams, Surface};
use proptest::prelude::*;

fn side() -> impl Strategy<Value = Side> {
    prop_oneof![Just(Side::Yes), Just(Side::No)]
}

#[derive(Debug, Clone)]
enum Op {
    Buy(Side, f64),
    Sell(Side, f64),
    Decay(i64),
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        (side(), 0.01f64..400.0).prop_map(|(s, a)| Op::Buy(s, a)),
        (side(), 0.01f64..400.0).prop_map(|(s, a)| Op::Sell(s, a)),
        (1i64..600).prop_map(Op::Decay),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    /// pm-AMM: after any sequence of trades and time decay, the pool holds
    /// the reserves its curve requires, and outstanding trader shares are
    /// fully backed by collateral paid in (collateral = pairs minted).
    #[test]
    fn pmamm_stays_solvent(p0 in 0.02f64..0.98, l in 100.0f64..50_000.0, ops in prop::collection::vec(op(), 1..40)) {
        let (mut a, deposit) = PmAmm::new(Fp::from_f64(l), Fp::from_f64(p0), 0, 3_600).unwrap();
        // Collateral in the system: LP deposit plus everything traders paid
        // minus everything they received. Pairs minted = collateral.
        let mut collateral = deposit;
        let mut held = [Fp::ZERO, Fp::ZERO]; // trader YES, NO
        let mut lp_tokens = [deposit.sub(a.x).unwrap(), deposit.sub(a.y).unwrap()];
        let mut now = 0i64;
        for o in ops {
            match o {
                Op::Buy(s, sh) => {
                    if let Ok(c) = a.buy(s, Fp::from_f64(sh)) {
                        collateral = collateral.add(c).unwrap();
                        let k = if s == Side::Yes { 0 } else { 1 };
                        held[k] = held[k].add(Fp::from_f64(sh)).unwrap();
                    }
                }
                Op::Sell(s, sh) => {
                    let k = if s == Side::Yes { 0 } else { 1 };
                    let sh = Fp::from_f64(sh).min(held[k]);
                    if sh.raw() > 0 {
                        if let Ok(c) = a.sell(s, sh) {
                            collateral = collateral.sub(c).unwrap();
                            held[k] = held[k].sub(sh).unwrap();
                        }
                    }
                }
                Op::Decay(dt) => {
                    now = (now + dt).min(3_500);
                    let (rx, ry) = a.decay_to(now).unwrap();
                    lp_tokens[0] = lp_tokens[0].add(rx).unwrap();
                    lp_tokens[1] = lp_tokens[1].add(ry).unwrap();
                }
            }
            prop_assert!(a.is_solvent().unwrap());
            // Token conservation: supply of each side == collateral.
            let yes = a.x.add(held[0]).unwrap().add(lp_tokens[0]).unwrap();
            let no = a.y.add(held[1]).unwrap().add(lp_tokens[1]).unwrap();
            prop_assert!((yes.raw() - collateral.raw()).abs() <= 8, "yes supply {} vs collateral {}", yes, collateral);
            prop_assert!((no.raw() - collateral.raw()).abs() <= 8, "no supply {} vs collateral {}", no, collateral);
        }
    }

    /// No AMM lets a trader profit from an immediate round trip.
    #[test]
    fn no_round_trip_profit(p0 in 0.05f64..0.95, sh in 0.01f64..500.0, s in side()) {
        let (mut a, _) = PmAmm::new(Fp::from_int(5_000), Fp::from_f64(p0), 0, 3_600).unwrap();
        if let Ok(c) = a.buy(s, Fp::from_f64(sh)) {
            let k = a.sell(s, Fp::from_f64(sh)).unwrap();
            prop_assert!(k <= c);
        }
        let (mut m, _) = Lmsr::new_at(Fp::from_int(500), Fp::from_f64(p0)).unwrap();
        if let Ok(c) = m.buy(s, Fp::from_f64(sh)) {
            let k = m.sell(s, Fp::from_f64(sh)).unwrap();
            prop_assert!(k <= c);
            prop_assert!(m.is_solvent());
        }
    }

    /// Buying a side never lowers its price; prices stay in (0, 1) and sum to 1.
    #[test]
    fn prices_monotone_in_trades(p0 in 0.05f64..0.95, sh in 0.01f64..300.0, s in side()) {
        let (mut a, _) = PmAmm::new(Fp::from_int(2_000), Fp::from_f64(p0), 0, 3_600).unwrap();
        let before = a.price(s).unwrap();
        if a.buy(s, Fp::from_f64(sh)).is_ok() {
            prop_assert!(a.price(s).unwrap() >= before);
        }
        let sum = a.price(Side::Yes).unwrap().add(a.price(Side::No).unwrap()).unwrap();
        prop_assert_eq!(sum, Fp::ONE);
    }

    /// Monotone projection removes every arbitrage violation.
    #[test]
    fn projection_is_arbitrage_free(cells in prop::collection::vec((0.0f64..1.0, 1.0f64..10_000.0), 9)) {
        let mut s = Surface::new(&[200, 500, 1_000], &[900, 3_600, 14_400]).unwrap();
        for (k, (p, d)) in cells.iter().enumerate() {
            s.set(k / 3, k % 3, Fp::from_f64(*p), Fp::from_f64(*d)).unwrap();
        }
        let proj = s.project_monotone(50).unwrap();
        prop_assert_eq!(proj.violations(Fp(1_000_000)).unwrap().count, 0);
        // Projection keeps probabilities in range.
        for i in 0..3 { for j in 0..3 {
            prop_assert!(proj.prob[i][j] >= Fp::ZERO && proj.prob[i][j] <= Fp::ONE);
        }}
    }

    /// Score is in [0,1] and adding depth-backed YES odds never lowers it.
    #[test]
    fn score_bounded_and_monotone(base in 0.0f64..0.5, bump in 0.0f64..0.5, depth in 1.0f64..10_000.0) {
        let mut s = Surface::new(&[200, 500, 1_000], &[900, 3_600, 14_400]).unwrap();
        for i in 0..3 { for j in 0..3 {
            s.set(i, j, Fp::from_f64(base / (i + 1) as f64), Fp::from_f64(depth)).unwrap();
        }}
        let p = ScoreParams::default_for(&s);
        let a = feed_risk_score(&s, &FeedSignals::default(), &p).unwrap().score;
        let mut t = s;
        for i in 0..3 { for j in 0..3 {
            t.set(i, j, Fp::from_f64((base + bump) / (i + 1) as f64), Fp::from_f64(depth)).unwrap();
        }}
        let b = feed_risk_score(&t, &FeedSignals::default(), &p).unwrap().score;
        prop_assert!(a >= Fp::ZERO && b <= Fp::ONE);
        prop_assert!(b.raw() + 10 >= a.raw());
    }

    /// Controller limits never move faster than the rate caps, whatever the
    /// score sequence.
    #[test]
    fn controller_respects_rate_caps(scores in prop::collection::vec(0.0f64..1.0, 1..120)) {
        let p = ControllerParams::default_perp(Fp::from_int(10_000_000), Fp::from_int(1_000_000));
        let mut c = ControllerState::new(&p).unwrap();
        for (k, s) in scores.iter().enumerate() {
            let o = c.step(Fp::from_f64(*s), 10 + 10 * k as u64, &p).unwrap();
            for ch in o.changes() {
                let d = ch.new.sub(ch.old).unwrap();
                match ch.field {
                    LimitField::MaxLeverage => {
                        if d.is_neg() { prop_assert!(d.abs().unwrap() <= p.rates.leverage_tighten); }
                        else { prop_assert!(d <= p.rates.leverage_loosen); }
                    }
                    LimitField::MarginMult => {
                        if d.is_neg() { prop_assert!(d.abs().unwrap() <= p.rates.mult_loosen); }
                        else { prop_assert!(d <= p.rates.mult_tighten); }
                    }
                    _ => {}
                }
            }
            prop_assert!(c.limits.max_leverage >= Fp::ONE);
            prop_assert!(c.limits.margin_mult >= Fp::ONE);
        }
    }

    /// The hedge optimizer always returns a plan that passes the on-chain verifier.
    #[test]
    fn hedge_plans_verify(prices in prop::collection::vec(0.001f64..0.9, 3), losses in prop::collection::vec(0.0f64..1_000.0, 4), alpha in 0.0f64..1.0) {
        let mut l = losses.clone();
        l.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let scen: Vec<Scenario> = [100u32, 400, 900, 2_000].iter().zip(l).map(|(&d, x)| Scenario { drift_bps: d, loss: Fp::from_f64(x) }).collect();
        let offers = [
            Offer { threshold_bps: 200, price: Fp::from_f64(prices[0]) },
            Offer { threshold_bps: 500, price: Fp::from_f64(prices[1]) },
            Offer { threshold_bps: 1_000, price: Fp::from_f64(prices[2]) },
        ];
        let plan = optimize(&scen, &offers, Fp::from_f64(alpha), 2_000).unwrap();
        prop_assert!(verify(&plan, Fp::ZERO).is_ok());
    }
}
