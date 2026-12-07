//! Desert Mode and ghost fills, run against the real order book, event
//! queue, engine rules and oracle TWAP.
//!
//! Desert: random trading between several accounts while keepers crank,
//! then the keepers halt. Desert Mode can only start once the crank gap
//! passes the limit. Each market settles at the reference TWAP from the
//! oracle ring and every account exits in random order with the same
//! arithmetic as `desert_exit`. Every account must receive exactly its
//! equity at the settlement price, and the vault must cover every exit.
//!
//! Ghost fills: an account with a matched fill still in the queue may not
//! withdraw, so a fill can never point at collateral that already left.

use anchor_lang::__private::bytemuck::Zeroable;
use anchor_lang::prelude::Pubkey;
use canary_math::Fp;
use oracle_aggregator::logic::twap;
use perp_engine::book::{EventQueue, FillEvent, OrderBook, OrderSide};
use perp_engine::engine::{self, Slot};
use proptest::prelude::*;

const N: usize = 5;
const DEPOSIT_UNITS: u64 = 5_000_000_000; // 5,000 with 6 decimals
const DESERT_AFTER: u64 = 1_000;

fn key(i: usize) -> Pubkey {
    Pubkey::new_from_array([i as u8 + 1; 32])
}

struct Ledger {
    total_collateral: Fp,
    pnl_settled: Fp,
    insurance: Fp,
    deficit: Fp,
    vault_units: u64,
}

impl Ledger {
    /// The program's check_solvency.
    fn solvent(&self) -> bool {
        let held = Fp::from_units(self.vault_units, 6).unwrap().add(self.deficit).unwrap();
        let owed = self.total_collateral.sub(self.pnl_settled).unwrap().add(self.insurance).unwrap();
        owed <= held
    }
}

struct World {
    book: Box<OrderBook>,
    queue: Box<EventQueue>,
    coll: [Fp; N],
    slot: [Slot; N],
    l: Ledger,
}

impl World {
    fn new() -> World {
        let mut slot = [Slot::default(); N];
        for s in slot.iter_mut() {
            s.active = true;
        }
        let d = Fp::from_units(DEPOSIT_UNITS, 6).unwrap();
        World {
            book: Box::new(OrderBook::zeroed()),
            queue: Box::new(EventQueue::zeroed()),
            coll: [d; N],
            slot,
            l: Ledger {
                total_collateral: d.mul_int(N as i128).unwrap(),
                pnl_settled: Fp::ZERO,
                insurance: Fp::ZERO,
                deficit: Fp::ZERO,
                vault_units: DEPOSIT_UNITS * N as u64,
            },
        }
    }

    fn credit(&mut self, i: usize, d: Fp) {
        self.coll[i] = self.coll[i].add(d).unwrap();
        self.l.total_collateral = self.l.total_collateral.add(d).unwrap();
        self.l.pnl_settled = self.l.pnl_settled.add(d).unwrap();
    }

    fn crank(&mut self) {
        while let Some(e) = self.queue.pop() {
            let i = e.maker.to_bytes()[0] as usize - 1;
            let q = Fp::from_int(e.size as i64);
            let sign = if e.taker_side == 0 { -1 } else { 1 };
            let d = engine::fill(&mut self.slot[i].pos, q.mul_int(sign).unwrap(), Fp::from_int(e.price as i64), Fp::ZERO).unwrap();
            let s = &mut self.slot[i];
            if sign < 0 {
                s.open_asks = s.open_asks.sub(q).unwrap().max(Fp::ZERO)
            } else {
                s.open_bids = s.open_bids.sub(q).unwrap().max(Fp::ZERO)
            }
            self.credit(i, d);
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
            let d = engine::fill(&mut self.slot[i].pos, Fp::from_int(f.size as i64).mul_int(side.sign() as i128).unwrap(), Fp::from_int(f.price as i64), Fp::ZERO).unwrap();
            self.credit(i, d);
            assert!(self.queue.push(FillEvent { maker: f.maker, taker: key(i), maker_order_id: f.maker_order_id, price: f.price, size: f.size, seq: 0, taker_side: side as u8, _pad: [0; 7] }));
        }
        r.remaining
    }

    /// The arithmetic of `desert_exit`. Returns the units paid.
    fn exit(&mut self, i: usize, settle: Fp) -> u64 {
        assert!(!self.queue.has_maker(&key(i)), "exits wait for the crank");
        let before = self.coll[i];
        let d = engine::desert_close(&mut self.slot[i], settle, Fp::ZERO).unwrap();
        let mut coll = before.add(d).unwrap();
        let (_, rest) = engine::absorb(coll, &mut self.l.insurance).unwrap();
        if coll.is_neg() {
            coll = Fp::ZERO;
        }
        let amount = coll.to_units_down(6).unwrap().min(self.l.vault_units);
        coll = coll.sub(Fp::from_units(amount, 6).unwrap()).unwrap();
        self.l.vault_units -= amount;
        self.l.deficit = self.l.deficit.add(rest).unwrap();
        self.l.total_collateral = self.l.total_collateral.add(coll.sub(before).unwrap()).unwrap();
        self.l.pnl_settled = self.l.pnl_settled.add(d).unwrap();
        self.coll[i] = coll;
        assert!(self.l.solvent(), "ledger stays balanced through every exit");
        amount
    }
}

#[derive(Debug, Clone)]
enum Op {
    Limit(usize, bool, u64, u64),
    Market(usize, bool, u64),
    Crank,
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        4 => (0..N, any::<bool>(), 95u64..105, 1u64..8).prop_map(|(i, b, p, s)| Op::Limit(i, b, p, s)),
        3 => (0..N, any::<bool>(), 1u64..8).prop_map(|(i, b, s)| Op::Market(i, b, s)),
        2 => Just(Op::Crank),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(200))]
    #[test]
    fn every_account_exits_with_its_equity_at_the_reference_twap(
        ops in prop::collection::vec(op(), 1..80),
        refs in prop::collection::vec(90i64..110, 1..20),
        order in Just((0..N).collect::<Vec<_>>()).prop_shuffle(),
    ) {
        let mut w = World::new();
        let mut last_crank = 0u64;
        let mut slot = 0u64;
        for o in ops {
            slot += 10;
            match o {
                Op::Crank => { w.crank(); last_crank = slot; }
                Op::Limit(i, bid, price, lots) => {
                    if w.queue.free() < perp_engine::book::MAX_MATCHES { w.crank(); }
                    let side = if bid { OrderSide::Bid } else { OrderSide::Ask };
                    let rem = w.take(i, side, price, lots);
                    if rem > 0 && w.book.insert(side, key(i), price, rem, 0, false).is_ok() {
                        let q = Fp::from_int(rem as i64);
                        if bid { w.slot[i].open_bids = w.slot[i].open_bids.add(q).unwrap() } else { w.slot[i].open_asks = w.slot[i].open_asks.add(q).unwrap() }
                    }
                }
                Op::Market(i, bid, lots) => {
                    if w.queue.free() < perp_engine::book::MAX_MATCHES { w.crank(); }
                    w.take(i, if bid { OrderSide::Bid } else { OrderSide::Ask }, if bid { 200 } else { 1 }, lots);
                }
            }
            prop_assert!(w.l.solvent(), "ledger balanced while trading");
            // Keepers are alive: Desert Mode cannot start.
            prop_assert!(!engine::desert_due(slot, last_crank, DESERT_AFTER));
            last_crank = slot.max(last_crank);
        }

        // Keepers halt. Nothing can trigger until the gap passes the limit.
        prop_assert!(!engine::desert_due(slot + DESERT_AFTER, slot, DESERT_AFTER));
        prop_assert!(engine::desert_due(slot + DESERT_AFTER + 1, slot, DESERT_AFTER));

        // Settlement price: reference TWAP over the oracle ring.
        let obs: Vec<(i64, i64)> = refs.iter().enumerate().map(|(k, p)| (k as i64 * 60, *p)).collect();
        let end = obs.last().unwrap().0 + 60;
        let settle = Fp::from_int(twap(&obs, end - 1_800, end).unwrap());

        // Anyone can crank queued fills (consume_events stays open).
        w.crank();
        let equity: Vec<Fp> = (0..N).map(|i| w.coll[i].add(w.slot[i].pos.upnl(settle).unwrap()).unwrap()).collect();
        let bankrupt = equity.iter().any(|e| e.is_neg());
        let mut paid = 0u64;
        for &i in &order {
            let got = w.exit(i, settle);
            paid += got;
            if !bankrupt {
                prop_assert_eq!(got, equity[i].to_units_down(6).unwrap(), "account {} gets its equity", i);
            }
            prop_assert!(w.slot[i].pos.base.is_zero() && w.slot[i].open_bids.is_zero() && w.slot[i].open_asks.is_zero());
        }
        // Everything owed left the vault; only rounding dust (no fees here) stays.
        prop_assert!(paid <= DEPOSIT_UNITS * N as u64);
        if !bankrupt {
            prop_assert!(w.l.vault_units <= N as u64, "dust only: {}", w.l.vault_units);
        }
    }
}

#[test]
fn a_matched_fill_locks_the_maker_until_cranked() {
    let mut w = World::new();
    // Account 0 rests a bid; account 1 sells into it.
    w.book.insert(OrderSide::Bid, key(0), 100, 10, 0, false).unwrap();
    w.slot[0].open_bids = Fp::from_int(10);
    assert_eq!(w.take(1, OrderSide::Ask, 100, 10), 0);
    // Between match and settlement the maker's balances cannot move: the
    // withdraw and exit guards see the queued fill.
    assert!(w.queue.has_maker(&key(0)));
    assert!(!w.queue.has_maker(&key(1)), "the taker settled in place_order");
    // After the crank the fill is applied and the maker may leave.
    w.crank();
    assert!(!w.queue.has_maker(&key(0)));
    assert_eq!(w.slot[0].pos.base, Fp::from_int(10));
    assert_eq!(w.slot[1].pos.base, Fp::from_int(-10));
    // Both legs exist, so positions net to zero: no phantom fill.
    assert!(w.slot[0].pos.base.add(w.slot[1].pos.base).unwrap().is_zero());
}
