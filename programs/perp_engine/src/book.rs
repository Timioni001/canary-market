//! Zero-copy central limit order book and fill event queue.
//!
//! Each side is a fixed-capacity slab kept sorted by price-time priority
//! (bids descending, asks ascending; equal prices keep arrival order). With
//! 64 orders per side, sorted insertion is a bounded memmove, which is
//! cheaper in compute than a tree for books this size.
//!
//! Matching is taker-driven inside `place_order`: the taker's own account
//! is updated in the same instruction, and every maker fill is pushed to the
//! event queue. A permissionless crank (`consume_events`) later applies the
//! fills to maker accounts. Orders do not lock collateral; instead resting
//! size counts toward the owner's initial margin (worst-case fill).

use anchor_lang::prelude::*;

pub const BOOK_DEPTH: usize = 64;
pub const QUEUE_LEN: usize = 128;
/// Bound on maker orders one instruction can match (compute budget).
pub const MAX_MATCHES: usize = 12;

#[derive(Clone, Copy, Debug, PartialEq, Eq, AnchorSerialize, AnchorDeserialize)]
pub enum OrderSide {
    Bid,
    Ask,
}

impl OrderSide {
    pub fn from_u8(v: u8) -> Option<OrderSide> {
        match v {
            0 => Some(OrderSide::Bid),
            1 => Some(OrderSide::Ask),
            _ => None,
        }
    }
    pub fn sign(self) -> i64 {
        match self {
            OrderSide::Bid => 1,
            OrderSide::Ask => -1,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, AnchorSerialize, AnchorDeserialize)]
pub enum OrderType {
    /// Match what crosses, rest the remainder.
    Limit,
    /// Match up to the price limit, never rest.
    Market,
    /// Rest only; rejected if it would cross.
    PostOnly,
    /// Immediate-or-cancel at the limit price.
    Ioc,
}

#[zero_copy]
#[derive(Default, Debug, PartialEq, Eq)]
pub struct Order {
    pub id: u64,
    /// Owner's margin account.
    pub owner: Pubkey,
    pub price: u64,
    pub size: u64,
    pub client_id: u64,
    pub reduce_only: u8,
    pub _pad: [u8; 7],
}

#[account(zero_copy)]
pub struct OrderBook {
    pub market: Pubkey,
    pub next_id: u64,
    pub n_bids: u32,
    pub n_asks: u32,
    pub bids: [Order; BOOK_DEPTH],
    pub asks: [Order; BOOK_DEPTH],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Match {
    pub maker: Pubkey,
    pub maker_order_id: u64,
    pub price: u64,
    pub size: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BookError {
    Full,
    WouldCross,
    NotFound,
}

/// Outcome of matching a taker order.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MatchResult {
    pub fills: Vec<Match>,
    pub filled: u64,
    pub remaining: u64,
    /// The taker's own resting orders removed by self-trade prevention,
    /// as (side of the resting order, size).
    pub self_cancelled: Vec<(OrderSide, u64)>,
}

impl OrderBook {
    fn side(&self, s: OrderSide) -> (&[Order; BOOK_DEPTH], usize) {
        match s {
            OrderSide::Bid => (&self.bids, self.n_bids as usize),
            OrderSide::Ask => (&self.asks, self.n_asks as usize),
        }
    }

    fn side_mut(&mut self, s: OrderSide) -> (&mut [Order; BOOK_DEPTH], &mut u32) {
        match s {
            OrderSide::Bid => (&mut self.bids, &mut self.n_bids),
            OrderSide::Ask => (&mut self.asks, &mut self.n_asks),
        }
    }

    pub fn orders(&self, s: OrderSide) -> &[Order] {
        let (o, n) = self.side(s);
        &o[..n]
    }

    pub fn best(&self, s: OrderSide) -> Option<u64> {
        self.orders(s).first().map(|o| o.price)
    }

    /// Mid price in ticks, if both sides have orders.
    pub fn mid(&self) -> Option<u64> {
        Some((self.best(OrderSide::Bid)? + self.best(OrderSide::Ask)?) / 2)
    }

    fn crosses(taker: OrderSide, limit: u64, maker_price: u64) -> bool {
        match taker {
            OrderSide::Bid => maker_price <= limit,
            OrderSide::Ask => maker_price >= limit,
        }
    }

    /// Would an order at `price` on `side` match immediately?
    pub fn would_cross(&self, side: OrderSide, price: u64) -> bool {
        let opp = match side {
            OrderSide::Bid => OrderSide::Ask,
            OrderSide::Ask => OrderSide::Bid,
        };
        self.best(opp).is_some_and(|b| Self::crosses(side, price, b))
    }

    /// Match a taker against the opposite side. Self-trade prevention
    /// cancels the taker's own resting orders it meets.
    pub fn match_taker(&mut self, taker: Pubkey, side: OrderSide, limit: u64, size: u64) -> MatchResult {
        let opp = match side {
            OrderSide::Bid => OrderSide::Ask,
            OrderSide::Ask => OrderSide::Bid,
        };
        let mut r = MatchResult { remaining: size, ..Default::default() };
        let (orders, n) = self.side_mut(opp);
        let mut consumed = 0usize;
        let mut matches = 0usize;
        while consumed < *n as usize && r.remaining > 0 && matches < MAX_MATCHES {
            let o = &mut orders[consumed];
            if !Self::crosses(side, limit, o.price) {
                break;
            }
            if o.owner == taker {
                r.self_cancelled.push((opp, o.size));
                o.size = 0;
                consumed += 1;
                continue;
            }
            let q = o.size.min(r.remaining);
            r.fills.push(Match { maker: o.owner, maker_order_id: o.id, price: o.price, size: q });
            o.size -= q;
            r.remaining -= q;
            r.filled += q;
            matches += 1;
            if o.size == 0 {
                consumed += 1;
            }
        }
        if consumed > 0 {
            let len = *n as usize;
            orders.copy_within(consumed..len, 0);
            for o in orders[len - consumed..len].iter_mut() {
                *o = Order::default();
            }
            *n -= consumed as u32;
        }
        r
    }

    /// Insert a resting order with price-time priority. Returns its id.
    pub fn insert(&mut self, side: OrderSide, owner: Pubkey, price: u64, size: u64, client_id: u64, reduce_only: bool) -> core::result::Result<u64, BookError> {
        if self.would_cross(side, price) {
            return Err(BookError::WouldCross);
        }
        let id = self.next_id;
        let (orders, n) = self.side_mut(side);
        let len = *n as usize;
        if len >= BOOK_DEPTH {
            return Err(BookError::Full);
        }
        // First index whose price is strictly worse than ours.
        let pos = orders[..len]
            .iter()
            .position(|o| match side {
                OrderSide::Bid => o.price < price,
                OrderSide::Ask => o.price > price,
            })
            .unwrap_or(len);
        orders.copy_within(pos..len, pos + 1);
        orders[pos] = Order { id, owner, price, size, client_id, reduce_only: reduce_only as u8, _pad: [0; 7] };
        *n += 1;
        self.next_id += 1;
        Ok(id)
    }

    /// Remove an order by id; only its owner may cancel.
    pub fn cancel(&mut self, side: OrderSide, id: u64, owner: Pubkey) -> core::result::Result<Order, BookError> {
        let (orders, n) = self.side_mut(side);
        let len = *n as usize;
        let i = orders[..len].iter().position(|o| o.id == id && o.owner == owner).ok_or(BookError::NotFound)?;
        let o = orders[i];
        orders.copy_within(i + 1..len, i);
        orders[len - 1] = Order::default();
        *n -= 1;
        Ok(o)
    }
}

#[zero_copy]
#[derive(Default, Debug, PartialEq, Eq)]
pub struct FillEvent {
    pub maker: Pubkey,
    pub taker: Pubkey,
    pub maker_order_id: u64,
    pub price: u64,
    pub size: u64,
    pub seq: u64,
    /// Side of the taker: 0 bid (maker sold), 1 ask (maker bought).
    pub taker_side: u8,
    pub _pad: [u8; 7],
}

#[account(zero_copy)]
pub struct EventQueue {
    pub market: Pubkey,
    pub head: u32,
    pub count: u32,
    pub seq: u64,
    pub events: [FillEvent; QUEUE_LEN],
}

impl EventQueue {
    pub fn free(&self) -> usize {
        QUEUE_LEN - self.count as usize
    }

    pub fn push(&mut self, mut e: FillEvent) -> bool {
        if self.count as usize >= QUEUE_LEN {
            return false;
        }
        e.seq = self.seq;
        self.seq += 1;
        let i = (self.head as usize + self.count as usize) % QUEUE_LEN;
        self.events[i] = e;
        self.count += 1;
        true
    }

    pub fn peek(&self) -> Option<&FillEvent> {
        (self.count > 0).then(|| &self.events[self.head as usize])
    }

    /// Does `maker` have a matched fill not yet applied to its account?
    /// Such an account may not withdraw or exit until the crank runs, so a
    /// fill can never point at funds that have left (no ghost fills).
    pub fn has_maker(&self, maker: &Pubkey) -> bool {
        (0..self.count as usize).any(|i| self.events[(self.head as usize + i) % QUEUE_LEN].maker == *maker)
    }

    pub fn pop(&mut self) -> Option<FillEvent> {
        let e = *self.peek()?;
        self.events[self.head as usize] = FillEvent::default();
        self.head = ((self.head as usize + 1) % QUEUE_LEN) as u32;
        self.count -= 1;
        Some(e)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anchor_lang::__private::bytemuck::Zeroable;

    fn pk(n: u8) -> Pubkey {
        Pubkey::new_from_array([n; 32])
    }

    #[test]
    fn price_time_priority_and_matching() {
        let mut b = OrderBook::zeroed();
        let a1 = b.insert(OrderSide::Ask, pk(1), 101, 5, 0, false).unwrap();
        let a2 = b.insert(OrderSide::Ask, pk(2), 100, 3, 0, false).unwrap();
        let a3 = b.insert(OrderSide::Ask, pk(3), 100, 4, 0, false).unwrap();
        b.insert(OrderSide::Bid, pk(4), 98, 10, 0, false).unwrap();
        assert_eq!(b.best(OrderSide::Ask), Some(100));
        assert_eq!(b.mid(), Some(99));
        assert_eq!(b.insert(OrderSide::Bid, pk(5), 100, 1, 0, false), Err(BookError::WouldCross));

        let r = b.match_taker(pk(9), OrderSide::Bid, 101, 9);
        assert_eq!(r.filled, 9);
        assert_eq!(
            r.fills,
            vec![
                Match { maker: pk(2), maker_order_id: a2, price: 100, size: 3 },
                Match { maker: pk(3), maker_order_id: a3, price: 100, size: 4 },
                Match { maker: pk(1), maker_order_id: a1, price: 101, size: 2 },
            ]
        );
        assert_eq!(b.orders(OrderSide::Ask).len(), 1);
        assert_eq!(b.orders(OrderSide::Ask)[0].size, 3);
        // Limit stops matching.
        let r = b.match_taker(pk(9), OrderSide::Bid, 100, 5);
        assert_eq!((r.filled, r.remaining), (0, 5));
    }

    #[test]
    fn self_trade_prevention_and_cancel() {
        let mut b = OrderBook::zeroed();
        b.insert(OrderSide::Ask, pk(1), 100, 2, 0, false).unwrap();
        b.insert(OrderSide::Ask, pk(2), 100, 2, 0, false).unwrap();
        let r = b.match_taker(pk(1), OrderSide::Bid, 100, 3);
        assert_eq!(r.self_cancelled, vec![(OrderSide::Ask, 2)]);
        assert_eq!(r.filled, 2);
        assert_eq!(b.n_asks, 0);
        let id = b.insert(OrderSide::Bid, pk(3), 90, 1, 7, true).unwrap();
        assert_eq!(b.cancel(OrderSide::Bid, id, pk(4)), Err(BookError::NotFound));
        assert_eq!(b.cancel(OrderSide::Bid, id, pk(3)).unwrap().client_id, 7);
        assert_eq!(b.n_bids, 0);
    }

    #[test]
    fn capacity_and_queue() {
        let mut b = OrderBook::zeroed();
        for i in 0..BOOK_DEPTH as u64 {
            b.insert(OrderSide::Bid, pk(1), 50 + i, 1, 0, false).unwrap();
        }
        assert_eq!(b.insert(OrderSide::Bid, pk(1), 10, 1, 0, false), Err(BookError::Full));
        assert!(b.bids.windows(2).all(|w| w[0].price >= w[1].price));

        let mut q = EventQueue::zeroed();
        for i in 0..QUEUE_LEN {
            assert!(q.push(FillEvent { size: i as u64, ..Default::default() }));
        }
        assert!(!q.push(FillEvent::default()));
        assert_eq!(q.pop().unwrap().size, 0);
        assert!(q.push(FillEvent { size: 999, ..Default::default() }));
        let mut last = 0;
        while let Some(e) = q.pop() {
            last = e.size;
        }
        assert_eq!(last, 999);
    }
}

#[cfg(test)]
mod layout {
    use super::*;

    /// Clients pre-allocate these accounts (`#[account(zero)]`); keep the
    /// sizes in client/layout.ts in step with these.
    #[test]
    fn account_sizes() {
        assert_eq!(core::mem::size_of::<Order>(), 72);
        assert_eq!(core::mem::size_of::<FillEvent>(), 104);
        assert_eq!(8 + core::mem::size_of::<OrderBook>(), 9_272);
        assert_eq!(8 + core::mem::size_of::<EventQueue>(), 13_368);
    }
}
