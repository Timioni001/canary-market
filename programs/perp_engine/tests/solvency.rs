//! Property test of the perp ledger: random deposits, trades, price paths
//! (including a manipulated trading feed), funding and liquidations. After
//! every step the vault's token balance covers lp + insurance + trader
//! collateral, and no account is left with negative collateral.

use anchor_lang::prelude::Pubkey;
use canary_math::controller::RiskState;
use canary_math::margin::LiquidationParams;
use canary_math::Fp;
use perp_engine::engine::{self, MarketParams, PriceCtx};
use perp_engine::{PerpMarket, Trader};
use proptest::prelude::*;

fn market(lp: u64) -> PerpMarket {
    PerpMarket {
        admin: Pubkey::default(),
        feed: Pubkey::default(),
        risk_market: Pubkey::default(),
        collateral_mint: Pubkey::default(),
        vault: Pubkey::default(),
        hedge_authority: Pubkey::default(),
        market_id: [0; 16],
        im_weight: Fp::from_bps(500).raw(),
        mm_weight: Fp::from_bps(300).raw(),
        fee: Fp::from_bps(5).raw(),
        skew_scale: Fp::from_int(1_000_000).raw(),
        max_price_age_secs: 30,
        cum_funding: 0,
        funding_last_ts: 0,
        oi_long: 0,
        oi_short: 0,
        net_quote: 0,
        lp_balance: Fp::from_int(lp as i64).raw(),
        lp_shares: 0,
        hedge_outstanding: 0,
        insurance: 0,
        trader_collateral: 0,
        bad_debt_total: 0,
        volume: 0,
        bump: 0,
    }
}

fn params(m: &PerpMarket, state: RiskState) -> MarketParams {
    let lev = [20, 15, 8, 2][state as usize];
    MarketParams {
        im_weight: Fp(m.im_weight),
        mm_weight: Fp(m.mm_weight),
        fee: Fp(m.fee),
        max_leverage: Fp::from_int(lev),
        margin_mult: Fp::ONE,
        oi_cap: Fp::from_int(60_000_000),
        account_cap: Fp::from_int(30_000_000),
        reduce_only: state == RiskState::Halted,
        cum_funding: Fp(m.cum_funding),
    }
}

#[derive(Debug, Clone)]
enum Op {
    Trade(usize, i64),
    Move(i64, i64),
    Liquidate(usize),
    Funding(i64),
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        3 => (0usize..4, -400i64..400).prop_map(|(t, s)| Op::Trade(t, s)),
        3 => (-800i64..800, -3000i64..3000).prop_map(|(r, d)| Op::Move(r, d)),
        2 => (0usize..4).prop_map(Op::Liquidate),
        1 => (1i64..3_600).prop_map(Op::Funding),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(200))]
    #[test]
    fn vault_covers_claims(state_idx in 0u8..4, ops in prop::collection::vec(op(), 1..80)) {
        let state = RiskState::from_u8(state_idx).unwrap();
        let mut m = market(500_000);
        let mut vault_units: u64 = 500_000 * 1_000_000;
        let mut traders: Vec<Trader> = (0..4).map(|_| Trader {
            owner: Pubkey::default(), market: Pubkey::default(),
            collateral: Fp::from_int(2_000).raw(), base: 0, quote: 0, last_cum_funding: 0, liq_count: 0, liq_last_slot: 0,
        }).collect();
        m.trader_collateral = Fp::from_int(8_000).raw();
        vault_units += 8_000 * 1_000_000;
        let (mut reference, mut trading) = (100.0f64, 100.0f64);
        let mut now = 0i64;
        for o in ops {
            let dev = ((trading - reference).abs() / reference * 10_000.0) as u32;
            let px = PriceCtx { trading: Fp::from_f64(trading), reference: Fp::from_f64(reference), deviation_bps: dev, state };
            match o {
                Op::Move(r, d) => {
                    reference = (reference * (1.0 + r as f64 / 10_000.0)).max(1.0);
                    trading = (reference * (1.0 + d as f64 / 10_000.0)).max(1.0);
                }
                Op::Funding(dt) => {
                    now += dt;
                    let idx = px.settle_price();
                    let mark = engine::skew_mark(idx, Fp(m.oi_long), Fp(m.oi_short), Fp(m.skew_scale)).unwrap();
                    let mut fs = canary_math::funding::FundingState { cumulative: Fp(m.cum_funding), last_ts: m.funding_last_ts };
                    fs.accrue(mark, idx, now, &Default::default()).unwrap();
                    m.cum_funding = fs.cumulative.raw();
                    m.funding_last_ts = fs.last_ts;
                }
                Op::Trade(i, s) => {
                    let t = &mut traders[i];
                    let size = Fp::from_int(s);
                    if size.is_zero() { continue; }
                    let limit = if s > 0 { Fp::from_int(1_000_000) } else { Fp::ZERO };
                    let old = t.position();
                    if let Ok(Ok(r)) = engine::trade(Fp(t.collateral), &old, size, limit, &params(&m, state), &px, Fp(m.oi_long), Fp(m.oi_short)) {
                        m.apply_trade(&old, &r).unwrap();
                        t.set_position(&r.position, r.collateral);
                    }
                }
                Op::Liquidate(i) => {
                    let t = &mut traders[i];
                    let pos = t.position();
                    if pos.base.is_zero() { continue; }
                    let mp = params(&m, state);
                    if engine::is_liquidatable(Fp(t.collateral), &pos, &mp, &px).unwrap() {
                        let r = engine::liquidate(Fp(t.collateral), &pos, &mp, &px, &LiquidationParams::default()).unwrap();
                        let (reward, _) = m.apply_liquidation(&pos, Fp(t.collateral), &r).unwrap();
                        t.set_position(&r.position, r.collateral);
                        vault_units -= reward;
                    }
                }
            }
            for t in &traders {
                prop_assert!(t.collateral >= 0, "negative trader collateral");
            }
            let sum: i128 = traders.iter().map(|t| t.collateral).sum();
            prop_assert_eq!(sum, m.trader_collateral);
            // The LP vault can run negative only through uncovered bad debt,
            // which a 500k vault against 8k of trader margin cannot reach.
            prop_assert!(m.check_solvency(vault_units).is_ok(), "insolvent: lp {} ins {} tc {}", m.lp_balance, m.insurance, m.trader_collateral);
        }
    }
}
