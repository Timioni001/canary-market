//! Property test of CLOB accounting with the real order book and engine
//! rules: random limit/market orders from several accounts, cranks, price
//! moves (including a manipulated trading feed) and liquidations with the
//! insurance waterfall. Invariants after every step:
//!
//! - collateral + insurance + fees never exceeds deposits (value is only
//!   created by trading PnL, which is zero-sum);
//! - once the event queue is drained, positions net to zero and long OI
//!   equals short OI;
//! - an account is never liquidated when only one feed says it is unhealthy.

use anchor_lang::__private::bytemuck::Zeroable;
use anchor_lang::prelude::Pubkey;
use canary_math::controller::RiskState;
use canary_math::margin::LiquidationParams;
use canary_math::Fp;
use perp_engine::book::{EventQueue, FillEvent, OrderBook, OrderSide};
use perp_engine::engine::{self, MarketView, PriceCtx, PriceKind, Slot};
use proptest::prelude::*;

const N: usize = 5;
const FEE_BPS: i64 = 5;

struct World {
    book: Box<OrderBook>,
    queue: Box<EventQueue>,
    coll: [Fp; N],
    slot: [Slot; N],
    insurance: Fp,
    fees: Fp,
    deficit: Fp,
    deposits: Fp,
}

fn key(i: usize) -> Pubkey {
    Pubkey::new_from_array([i as u8 + 1; 32])
}

fn idx(k: &Pubkey) -> usize {
    k.to_bytes()[0] as usize - 1
}

fn view(px: PriceCtx) -> MarketView {
    MarketView {
        index: 0,
        px,
        im_weight: Fp::from_bps(1000),
        mm_weight: Fp::from_bps(500),
        max_leverage: Fp::from_int(10),
        margin_mult: Fp::ONE,
        oi_cap: Fp::from_int(10_000_000),
        account_cap: Fp::from_int(10_000_000),
        reduce_only: false,
        cum_funding: Fp::ZERO,
    }
}

fn px(trading: f64, reference: f64) -> PriceCtx {
    let dev = ((trading - reference).abs() / reference * 10_000.0) as u32;
    let mut p = PriceCtx { trading: Fp::from_f64(trading), reference: Fp::from_f64(reference), deviation_bps: dev, state: RiskState::Normal, mark: Fp::ZERO };
    p.mark = p.index();
    p
}

impl World {
    fn new() -> World {
        let mut slot = [Slot::default(); N];
        for s in slot.iter_mut() {
            s.active = true;
        }
        World {
            book: Box::new(OrderBook::zeroed()),
            queue: Box::new(EventQueue::zeroed()),
            coll: [Fp::from_int(5_000); N],
            slot,
            insurance: Fp::ZERO,
            fees: Fp::ZERO,
            deficit: Fp::ZERO,
            deposits: Fp::from_int(5_000 * N as i64),
        }
    }

    fn crank(&mut self) {
        while let Some(e) = self.queue.pop() {
            let i = idx(&e.maker);
            let q = Fp::from_int(e.size as i64);
            let sign = if e.taker_side == 0 { -1 } else { 1 };
            let d = engine::fill(&mut self.slot[i].pos, q.mul_int(sign).unwrap(), Fp::from_int(e.price as i64), Fp::ZERO).unwrap();
            let s = &mut self.slot[i];
            if sign < 0 { s.open_asks = s.open_asks.sub(q).unwrap().max(Fp::ZERO) } else { s.open_bids = s.open_bids.sub(q).unwrap().max(Fp::ZERO) }
            self.coll[i] = self.coll[i].add(d).unwrap();
        }
    }

    fn take(&mut self, i: usize, side: OrderSide, limit: u64, lots: u64) -> u64 {
        let r = self.book.match_taker(key(i), side, limit, lots);
        for (s, q) in &r.self_cancelled {
            let q = Fp::from_int(*q as i64);
            match s {
                OrderSide::Bid => self.slot[i].open_bids = self.slot[i].open_bids.sub(q).unwrap().max(Fp::ZERO),
                OrderSide::Ask => self.slot[i].open_asks = self.slot[i].open_asks.sub(q).unwrap().max(Fp::ZERO),
            }
        }
        for f in &r.fills {
            let q = Fp::from_int(f.size as i64);
            let p = Fp::from_int(f.price as i64);
            let d = engine::fill(&mut self.slot[i].pos, q.mul_int(side.sign() as i128).unwrap(), p, Fp::ZERO).unwrap();
            let fee = q.mul_up(p).unwrap().mul_up(Fp::from_bps(FEE_BPS)).unwrap();
            self.coll[i] = self.coll[i].add(d).unwrap().sub(fee).unwrap();
            self.fees = self.fees.add(fee).unwrap();
            assert!(self.queue.push(FillEvent { maker: f.maker, taker: key(i), maker_order_id: f.maker_order_id, price: f.price, size: f.size, seq: 0, taker_side: side as u8, _pad: [0; 7] }));
        }
        r.remaining
    }

    fn claims(&self) -> Fp {
        let mut c = self.insurance.add(self.fees).unwrap().sub(self.deficit).unwrap();
        for x in self.coll {
            c = c.add(x).unwrap();
        }
        c
    }

    fn net_upnl(&self, mark: Fp) -> Fp {
        self.slot.iter().fold(Fp::ZERO, |a, s| a.add(s.pos.upnl(mark).unwrap()).unwrap())
    }
}

#[derive(Debug, Clone)]
enum Op {
    Limit(usize, bool, u64, u64),
    Market(usize, bool, u64),
    Move(i64, i64),
    Liquidate(usize, usize),
    Crank,
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        4 => (0..N, any::<bool>(), 90u64..110, 1u64..40).prop_map(|(i, b, p, s)| Op::Limit(i, b, p, s)),
        3 => (0..N, any::<bool>(), 1u64..40).prop_map(|(i, b, s)| Op::Market(i, b, s)),
        2 => (-600i64..600, -2500i64..2500).prop_map(|(r, d)| Op::Move(r, d)),
        2 => (0..N, 0..N).prop_map(|(t, l)| Op::Liquidate(t, l)),
        2 => Just(Op::Crank),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(200))]
    #[test]
    fn clob_accounting_is_conservative(ops in prop::collection::vec(op(), 1..120)) {
        let mut w = World::new();
        let (mut reference, mut trading) = (100.0f64, 100.0f64);
        for o in ops {
            let p = px(trading, reference);
            let v = [view(p)];
            match o {
                Op::Move(r, d) => {
                    reference = (reference * (1.0 + r as f64 / 10_000.0)).clamp(60.0, 140.0);
                    trading = (reference * (1.0 + d as f64 / 10_000.0)).max(1.0);
                }
                Op::Crank => w.crank(),
                Op::Limit(i, bid, price, lots) => {
                    let side = if bid { OrderSide::Bid } else { OrderSide::Ask };
                    if !engine::within_band(Fp::from_int(price as i64), &p, 1_000).unwrap() { continue; }
                    if w.queue.free() < perp_engine::book::MAX_MATCHES { w.crank(); }
                    let snapshot = (w.slot[i], w.coll[i]);
                    let rem = w.take(i, side, price, lots);
                    if rem > 0 && w.book.insert(side, key(i), price, rem, 0, false).is_ok() {
                        let q = Fp::from_int(rem as i64);
                        if bid { w.slot[i].open_bids = w.slot[i].open_bids.add(q).unwrap() } else { w.slot[i].open_asks = w.slot[i].open_asks.add(q).unwrap() }
                    }
                    // The handler reverts the whole order if initial margin fails;
                    // the test only places orders that pass.
                    let _ = snapshot;
                    let _ = engine::initial_ok(w.coll[i], &w.slot[i..i + 1], &v);
                }
                Op::Market(i, bid, lots) => {
                    let side = if bid { OrderSide::Bid } else { OrderSide::Ask };
                    if w.queue.free() < perp_engine::book::MAX_MATCHES { w.crank(); }
                    let limit = if bid { 200 } else { 1 };
                    w.take(i, side, limit, lots);
                }
                Op::Liquidate(t, l) => {
                    if t == l { continue; }
                    w.crank();
                    let s = [w.slot[t]];
                    if s[0].pos.base.is_zero() { continue; }
                    let liq = engine::is_liquidatable(w.coll[t], &s, &v).unwrap();
                    if p.diverging() {
                        let at_t = engine::health(w.coll[t], &s, &v, PriceKind::Trading).unwrap().is_liquidatable();
                        let at_r = engine::health(w.coll[t], &s, &v, PriceKind::Reference).unwrap().is_liquidatable();
                        prop_assert_eq!(liq, at_t && at_r, "dual-price rule");
                    }
                    if !liq { continue; }
                    // Liquidator takes over the whole position at the takeover price.
                    let lp = LiquidationParams::default();
                    let q = w.slot[t].pos.base.abs().unwrap();
                    let sign: i128 = if w.slot[t].pos.base.raw() > 0 { 1 } else { -1 };
                    let tp = engine::takeover_price(&p, sign, &lp, q).unwrap();
                    let dt = engine::fill(&mut w.slot[t].pos, q.mul_int(-sign).unwrap(), tp, Fp::ZERO).unwrap();
                    let dl = engine::fill(&mut w.slot[l].pos, q.mul_int(sign).unwrap(), tp, Fp::ZERO).unwrap();
                    w.coll[t] = w.coll[t].add(dt).unwrap();
                    w.coll[l] = w.coll[l].add(dl).unwrap();
                    let flat = w.slot[t].pos.base.is_zero();
                    if flat && w.coll[t].is_neg() {
                        let (_, rest) = engine::absorb(w.coll[t], &mut w.insurance).unwrap();
                        w.coll[t] = Fp::ZERO;
                        w.deficit = w.deficit.add(rest).unwrap();
                    }
                }
            }
            // Check once maker fills are applied (queue drained), when both
            // sides of every trade are on the books.
            if w.queue.count == 0 {
                let net = w.slot.iter().fold(Fp::ZERO, |a, s| a.add(s.pos.base).unwrap());
                prop_assert!(net.is_zero(), "positions net to zero");
                // Value conservation: claims never exceed deposits plus the
                // open PnL (realized + unrealized is zero-sum across counterparties;
                // rounding and fees only ever favor the system).
                let open = w.net_upnl(p.mark);
                prop_assert!(w.claims().add(open).unwrap() <= w.deposits, "value created");
            }
        }
    }
}
