//! # perp_engine
//!
//! Perpetual futures on a central limit order book with portfolio margin.
//!
//! - **Order book**: zero-copy bid/ask slabs with price-time priority and a
//!   fill event queue. Limit, market, post-only, IOC and reduce-only orders.
//!   Takers settle in `place_order`; maker fills settle through the
//!   permissionless `consume_events` crank.
//! - **Portfolio margin**: one `MarginAccount` per user holds collateral and
//!   up to 8 positions across markets. Initial margin counts resting orders
//!   at their worst case. Per-market weights are tightened live by the risk
//!   controller.
//! - **Risk hooks**: every order and position change reads the market's live
//!   limits (max leverage, OI cap, account cap, margin multiplier,
//!   reduce-only) from the risk controller's `RiskMarket`.
//! - **Reference failover**: while a market's trading feed is diverging, its
//!   oracle index (and so the mark, the order price band and the liquidation
//!   prices) is the independent reference; liquidation needs the account to
//!   be unhealthy at both feeds, plus confirmations in distinct slots.
//! - **Funding**: mark (EMA of book basis, bounded by oracle confidence)
//!   versus index, clamped, accrued into a cumulative index and settled
//!   lazily on position touch.
//! - **Liquidation waterfall**: (1) partial close through the order book,
//!   (2) liquidator takeover with a capped incentive, (3) insurance fund,
//!   (4) auto-deleveraging of profitable positions.
//! - **Solvency**: `total_collateral - pnl_settled + insurance + fee_pool
//!   <= vault + adl_deficit`, checked by every handler that moves value.
//!   `pnl_settled` is the net trading PnL and funding credited to accounts:
//!   a realized profit is backed by the counterparty's open loss until that
//!   loss is realized too.
//! - **Desert Mode**: if no keeper crank lands for `desert_after_slots`,
//!   anyone may trigger it. The exchange becomes reduce-only and
//!   withdraw-only, each market settles at the reference TWAP from the
//!   oracle ring, and every user exits directly with `desert_exit`.
//! - **Liquidation receipts**: every liquidation emits the prices, margin
//!   ratios at both feeds and the dual-feed result it was decided on.
//! - **Solvency root**: a staked keeper posts a Merkle root of all account
//!   equities with total liabilities; the vault balance is read on chain.
//! - **Bonded markets**: anyone may list an isolated market by posting a
//!   bond that scales with the market's own canary odds. The keeper
//!   registry's stake vote can slash it into the insurance fund.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};
use canary_math::funding::{FundingParams, FundingState};
use canary_math::margin::{LiquidationParams, Position};
use canary_math::mark::{MarkParams, MarkState};
use canary_math::{Fp, MathError};
use oracle_aggregator::{MarketFeed, KEEPER_REGISTRY_ID};
use risk_controller::RiskMarket;

pub mod book;
pub mod engine;
use book::{EventQueue, FillEvent, OrderBook, OrderSide, OrderType};
use engine::{MarketView, PriceCtx, Slot, MAX_SLOTS};

declare_id!("4wPL4GWm4nXnivfZYpVKxQ4Rcwh362C7AygDs5cAB3ph");

pub const DECIMALS: u32 = 6;
/// Aggregator prices have 9 decimals; Fp has 12.
const PRICE_TO_FP: i128 = 1_000;
/// Desert Mode settles positions at the reference TWAP over this window,
/// ending at the feed's last observation.
pub const DESERT_TWAP_SECS: i64 = 1_800;
/// Byte offset of `Exchange::desert` in the account data (discriminator
/// included), for programs that read the flag without this crate.
pub const DESERT_FLAG_OFFSET: usize = 241;
/// After bad debt appears, auto-deleveraging waits this many slots so the
/// protection vault's junior and senior tranches can backstop it first.
pub const ADL_BACKSTOP_SLOTS: u64 = 150;
/// A risk oracle older than this cannot price a listing bond.
pub const BOND_ORACLE_MAX_SLOTS: u64 = 9_000;

#[program]
pub mod perp_engine {
    use super::*;

    pub fn init_exchange(ctx: Context<InitExchange>, args: InitExchangeArgs) -> Result<()> {
        require!(
            (args.insurance_share_bps as u32 + args.protection_share_bps as u32 + args.keeper_share_bps as u32) <= 10_000,
            PerpError::InvalidConfig
        );
        let e = &mut ctx.accounts.exchange;
        e.admin = ctx.accounts.admin.key();
        e.collateral_mint = ctx.accounts.collateral_mint.key();
        e.vault = ctx.accounts.vault.key();
        e.protection_fee_account = args.protection_fee_account;
        e.keeper_fee_account = args.keeper_fee_account;
        e.insurance_share_bps = args.insurance_share_bps;
        e.protection_share_bps = args.protection_share_bps;
        e.keeper_share_bps = args.keeper_share_bps;
        e.bump = ctx.bumps.exchange;
        e.desert_after_slots = args.desert_after_slots;
        e.last_crank_slot = Clock::get()?.slot;
        e.base_bond = args.base_bond;
        e.bond_odds_mult_bps = args.bond_odds_mult_bps;
        Ok(())
    }

    pub fn init_market(ctx: Context<InitMarket>, args: InitMarketArgs) -> Result<()> {
        let a = ctx.accounts;
        setup_market(&mut a.exchange, &mut a.market, &a.feed, &a.risk_market, &a.book, &a.event_queue, &args, ctx.bumps.market)
    }

    /// Permissionless listing. The deployer brings its own oracle feed, risk
    /// market and canary grid, and posts a bond of at least
    /// `required_bond(base_bond, odds, bond_odds_mult_bps)`, where `odds` is
    /// the market's own canary YES odds (smallest threshold, longest
    /// horizon) from its risk oracle: a feed the canaries call risky costs
    /// more to list. The market is isolated margin with its own OI cap.
    pub fn create_market_bonded(ctx: Context<CreateBonded>, args: InitMarketArgs, bond: u64, max_oi_notional: i128) -> Result<()> {
        require!(max_oi_notional > 0, PerpError::InvalidConfig);
        let required = {
            let ro = &ctx.accounts.risk_oracle;
            let data = ro.try_borrow_data()?;
            bond_required(&ctx.accounts.exchange, ro.owner, &data, &ctx.accounts.feed.key(), &ctx.accounts.risk_market.key())?
        };
        require!(bond >= required, PerpError::BondTooSmall);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.deployer_collateral.to_account_info(),
                    to: ctx.accounts.bond_vault.to_account_info(),
                    authority: ctx.accounts.deployer.to_account_info(),
                },
            ),
            bond,
        )?;
        let a = ctx.accounts;
        setup_market(&mut a.exchange, &mut a.market, &a.feed, &a.risk_market, &a.book, &a.event_queue, &args, ctx.bumps.market)?;
        let m = &mut a.market;
        m.isolated = 1;
        m.bond = bond;
        m.deployer = a.deployer.key();
        m.bond_vault = a.bond_vault.key();
        m.max_oi_notional = max_oi_notional;
        emit!(MarketBonded { market: m.key(), deployer: m.deployer, bond, required });
        Ok(())
    }

    // ----- Collateral -----

    pub fn create_margin_account(ctx: Context<CreateMargin>) -> Result<()> {
        let a = &mut ctx.accounts.margin;
        a.owner = ctx.accounts.owner.key();
        a.exchange = ctx.accounts.exchange.key();
        a.bump = ctx.bumps.margin;
        Ok(())
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        require!(amount > 0, PerpError::InvalidAmount);
        require!(ctx.accounts.exchange.desert == 0, PerpError::DesertMode);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.owner_collateral.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            amount,
        )?;
        let amt = units(amount)?;
        let a = &mut ctx.accounts.margin;
        a.collateral = add(a.collateral, amt)?;
        let e = &mut ctx.accounts.exchange;
        e.total_collateral = add(e.total_collateral, amt)?;
        e.check_solvency(ctx.accounts.vault.amount + amount)?;
        emit!(CollateralMoved { account: a.key(), amount: amt.raw() });
        Ok(())
    }

    /// Remaining accounts: (PerpMarket, MarketFeed, RiskMarket) for every
    /// market the account holds a position or orders in, then each of those
    /// markets' EventQueue in the same order. An account with matched fills
    /// not yet applied cannot withdraw (no ghost fills).
    pub fn withdraw<'info>(ctx: Context<'info, Withdraw<'info>>, amount: u64) -> Result<()> {
        let amt = units(amount)?;
        let rem = ctx.remaining_accounts;
        require!(rem.len() % 4 == 0, PerpError::MissingMarketAccounts);
        let n = rem.len() / 4;
        require_no_pending(ctx.accounts.margin.key(), &rem[..3 * n], &rem[3 * n..])?;
        let views = load_views(ctx.accounts.exchange.key(), None, &rem[..3 * n])?;
        let a = &ctx.accounts.margin;
        let new_coll = Fp(a.collateral).sub(amt).map_err(math_err)?;
        require!(!new_coll.is_neg(), PerpError::InsufficientCollateral);
        let slots = a.slots();
        require!(engine::initial_ok(new_coll, &slots, &views).map_err(views_err)?, PerpError::InsufficientCollateral);
        // While diverging, also hold initial margin at both feeds.
        for k in [engine::PriceKind::Trading, engine::PriceKind::Reference] {
            let h = engine::health(new_coll, &slots, &views, k).map_err(views_err)?;
            require!(h.equity >= h.maintenance, PerpError::InsufficientCollateral);
        }
        let e = &ctx.accounts.exchange;
        let seeds: &[&[u8]] = &[b"exchange", &[e.bump]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.owner_collateral.to_account_info(),
                    authority: ctx.accounts.exchange.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        ctx.accounts.margin.collateral = new_coll.raw();
        let e = &mut ctx.accounts.exchange;
        e.total_collateral = Fp(e.total_collateral).sub(amt).map_err(math_err)?.raw();
        e.check_solvency(ctx.accounts.vault.amount - amount)?;
        emit!(CollateralMoved { account: ctx.accounts.margin.key(), amount: -amt.raw() });
        Ok(())
    }

    // ----- Orders -----

    /// Remaining accounts: (PerpMarket, MarketFeed, RiskMarket) for every
    /// other market the account holds a position or orders in.
    pub fn place_order<'info>(mut ctx: Context<'info, PlaceOrder<'info>>, args: PlaceArgs) -> Result<()> {
        let side = OrderSide::from_u8(args.side).ok_or(error!(PerpError::InvalidOrder))?;
        let otype = match args.order_type {
            0 => OrderType::Limit,
            1 => OrderType::Market,
            2 => OrderType::PostOnly,
            3 => OrderType::Ioc,
            _ => return err!(PerpError::InvalidOrder),
        };
        require!(args.size > 0 && args.price > 0, PerpError::InvalidOrder);
        let a = &mut ctx.accounts;
        refresh_market(&mut a.market, &a.feed, &a.risk_market, &a.book)?;
        let this = market_view(&a.market, &a.feed, &a.risk_market)?;
        let mut views = load_views(a.exchange.key(), Some(this.index), ctx.remaining_accounts)?;
        views.push(this);

        let m = &a.market;
        let lot = Fp(m.lot_size);
        let price = Fp(m.tick_size).mul_int(args.price as i128).map_err(math_err)?;
        let size = lot.mul_int(args.size as i128).map_err(math_err)?;
        require!(engine::within_band(price, &this.px, m.band_bps).map_err(math_err)?, PerpError::OutsideBand);

        let margin_key = a.margin.key();
        // Isolated (bonded) markets: an account in one holds nothing else.
        let others = a.margin.slots.iter().any(|s| s.active == 1 && s.market != m.index);
        if m.isolated == 1 {
            require!(!others, PerpError::Isolated);
        } else {
            require!(a.margin.isolated == 0, PerpError::Isolated);
        }
        let si = a.margin.slot_index(m.index)?;
        let old = a.margin.slots[si].to_slot();
        let signed = size.mul_int(side.sign() as i128).map_err(math_err)?;
        let reducing = !old.pos.base.is_zero() && (old.pos.base.raw() > 0) != (signed.raw() > 0) && size <= old.pos.base.abs().map_err(math_err)?;
        if args.reduce_only || this.reduce_only || a.exchange.desert == 1 || m.bond_short == 1 {
            require!(reducing, PerpError::ReduceOnly);
        }

        let mut book = a.book.load_mut()?;
        let mut queue = a.event_queue.load_mut()?;
        if otype == OrderType::PostOnly {
            require!(!book.would_cross(side, args.price), PerpError::WouldCross);
        }
        let mut coll = Fp(a.margin.collateral);
        let mut slot = old;
        let mut fees = Fp::ZERO;
        let mut pnl = Fp::ZERO;
        let mut filled = 0u64;
        if otype != OrderType::PostOnly {
            require!(queue.free() >= book::MAX_MATCHES, PerpError::QueueFull);
            let r = book.match_taker(margin_key, side, args.price, args.size);
            for (s, q) in &r.self_cancelled {
                let q = lot.mul_int(*q as i128).map_err(math_err)?;
                match s {
                    OrderSide::Bid => slot.open_bids = slot.open_bids.sub(q).map_err(math_err)?.max(Fp::ZERO),
                    OrderSide::Ask => slot.open_asks = slot.open_asks.sub(q).map_err(math_err)?.max(Fp::ZERO),
                }
            }
            for f in &r.fills {
                let fp = Fp(m.tick_size).mul_int(f.price as i128).map_err(math_err)?;
                let q = lot.mul_int(f.size as i128).map_err(math_err)?;
                let delta = engine::fill(&mut slot.pos, q.mul_int(side.sign() as i128).map_err(math_err)?, fp, this.cum_funding).map_err(math_err)?;
                let fee = q.mul_up(fp).and_then(|n| n.mul_up(Fp(m.taker_fee))).map_err(math_err)?;
                coll = coll.add(delta).and_then(|c| c.sub(fee)).map_err(math_err)?;
                fees = fees.add(fee).map_err(math_err)?;
                pnl = pnl.add(delta).map_err(math_err)?;
                queue.push(FillEvent {
                    maker: f.maker,
                    taker: margin_key,
                    maker_order_id: f.maker_order_id,
                    price: f.price,
                    size: f.size,
                    seq: 0,
                    taker_side: args.side,
                    _pad: [0; 7],
                });
                emit!(Fill { market: m.key(), maker: f.maker, taker: margin_key, price: f.price, size: f.size, taker_side: args.side });
            }
            filled = r.filled;
            if r.remaining > 0 && otype == OrderType::Limit {
                rest(&mut book, &mut slot, side, margin_key, &args, r.remaining, lot)?;
            }
        } else {
            rest(&mut book, &mut slot, side, margin_key, &args, args.size, lot)?;
        }
        drop(book);
        drop(queue);

        // Risk hooks on exposure-increasing orders.
        let worst_new = slot.pos.base.add(slot.open_bids).map_err(math_err)?.abs().map_err(math_err)?.max(slot.pos.base.sub(slot.open_asks).map_err(math_err)?.abs().map_err(math_err)?);
        let worst_old = old.pos.base.add(old.open_bids).map_err(math_err)?.abs().map_err(math_err)?.max(old.pos.base.sub(old.open_asks).map_err(math_err)?.abs().map_err(math_err)?);
        let m = &mut a.market;
        m.apply_oi(&old.pos, &slot.pos).map_err(math_err)?;
        if worst_new > worst_old {
            let resting = worst_new.sub(slot.pos.base.abs().map_err(math_err)?).map_err(math_err)?;
            let oi_after = Fp(m.oi_long).max(Fp(m.oi_short)).add(resting).map_err(math_err)?;
            if m.max_oi_notional > 0 {
                require!(oi_after.mul_up(this.px.mark).map_err(math_err)? <= Fp(m.max_oi_notional), PerpError::OiCap);
            }
            engine::check_limits(&this, worst_new, oi_after).map_err(|r| match r {
                engine::LimitReject::ReduceOnly => error!(PerpError::ReduceOnly),
                engine::LimitReject::OiCap => error!(PerpError::OiCap),
                engine::LimitReject::AccountCap => error!(PerpError::AccountCap),
            })?;
            let mut slots = a.margin.slots();
            slots[si] = slot;
            require!(engine::initial_ok(coll, &slots, &views).map_err(views_err)?, PerpError::InsufficientCollateral);
        }
        let delta_coll = coll.sub(Fp(a.margin.collateral)).map_err(math_err)?;
        a.margin.slots[si].store(&slot);
        a.margin.collateral = coll.raw();
        a.margin.liq_count = 0;
        if m.isolated == 1 {
            a.margin.isolated = a.margin.slots[si].active;
        }
        let e = &mut a.exchange;
        e.total_collateral = Fp(e.total_collateral).add(delta_coll).map_err(math_err)?.raw();
        e.pnl_settled = Fp(e.pnl_settled).add(pnl).map_err(math_err)?.raw();
        e.fee_pool = Fp(e.fee_pool).add(fees).map_err(math_err)?.raw();
        m.volume = m.volume.saturating_add(filled as u128);
        e.check_solvency(a.vault.amount)?;
        emit!(OrderPlaced {
            market: m.key(),
            account: margin_key,
            side: args.side,
            order_type: args.order_type,
            price: args.price,
            size: args.size,
            filled,
            client_id: args.client_id,
            index_is_reference: this.px.diverging(),
        });
        Ok(())
    }

    pub fn cancel_order(mut ctx: Context<CancelOrder>, side: u8, order_id: u64) -> Result<()> {
        let side = OrderSide::from_u8(side).ok_or(error!(PerpError::InvalidOrder))?;
        let a = &mut ctx.accounts;
        let o = a.book.load_mut()?.cancel(side, order_id, a.margin.key()).map_err(|_| error!(PerpError::OrderNotFound))?;
        let lot = Fp(a.market.lot_size);
        let si = a.margin.slot_index(a.market.index)?;
        let mut s = a.margin.slots[si].to_slot();
        let q = lot.mul_int(o.size as i128).map_err(math_err)?;
        match side {
            OrderSide::Bid => s.open_bids = s.open_bids.sub(q).map_err(math_err)?.max(Fp::ZERO),
            OrderSide::Ask => s.open_asks = s.open_asks.sub(q).map_err(math_err)?.max(Fp::ZERO),
        }
        a.margin.slots[si].store(&s);
        emit!(OrderCancelled { market: a.market.key(), account: a.margin.key(), order_id });
        Ok(())
    }

    /// Permissionless crank: apply queued maker fills. Remaining accounts:
    /// the maker margin accounts of the next events, in order (each distinct
    /// account once is enough).
    pub fn consume_events<'info>(ctx: Context<'info, ConsumeEvents<'info>>, limit: u8) -> Result<()> {
        let m = &mut ctx.accounts.market;
        let lot = Fp(m.lot_size);
        let tick = Fp(m.tick_size);
        let cum = Fp(m.cum_funding);
        let mut queue = ctx.accounts.event_queue.load_mut()?;
        let mut makers: Vec<Account<'info, MarginAccount>> = Vec::new();
        for ai in ctx.remaining_accounts.iter() {
            let acc = Account::<MarginAccount>::try_from(ai)?;
            require_keys_eq!(acc.exchange, m.exchange, PerpError::WrongExchange);
            makers.push(acc);
        }
        let mut delta_total = Fp::ZERO;
        let mut done = 0u8;
        while done < limit {
            let Some(e) = queue.peek().copied() else { break };
            let Some(acc) = makers.iter_mut().find(|a| a.key() == e.maker) else { break };
            let si = acc.slot_index(m.index)?;
            let mut s = acc.slots[si].to_slot();
            let old = s.pos;
            let q = lot.mul_int(e.size as i128).map_err(math_err)?;
            // Maker trades the opposite side of the taker.
            let maker_sign: i128 = if e.taker_side == 0 { -1 } else { 1 };
            let delta = engine::fill(&mut s.pos, q.mul_int(maker_sign).map_err(math_err)?, tick.mul_int(e.price as i128).map_err(math_err)?, cum).map_err(math_err)?;
            if maker_sign < 0 {
                s.open_asks = s.open_asks.sub(q).map_err(math_err)?.max(Fp::ZERO);
            } else {
                s.open_bids = s.open_bids.sub(q).map_err(math_err)?.max(Fp::ZERO);
            }
            m.apply_oi(&old, &s.pos).map_err(math_err)?;
            acc.slots[si].store(&s);
            if m.isolated == 1 {
                acc.isolated = acc.slots[si].active;
            }
            acc.collateral = Fp(acc.collateral).add(delta).map_err(math_err)?.raw();
            delta_total = delta_total.add(delta).map_err(math_err)?;
            queue.pop();
            done += 1;
        }
        drop(queue);
        for acc in makers.iter() {
            acc.exit(&crate::ID)?;
        }
        let e = &mut ctx.accounts.exchange;
        e.total_collateral = Fp(e.total_collateral).add(delta_total).map_err(math_err)?.raw();
        e.pnl_settled = Fp(e.pnl_settled).add(delta_total).map_err(math_err)?.raw();
        e.check_solvency(ctx.accounts.vault.amount)?;
        emit!(EventsConsumed { market: m.key(), count: done });
        Ok(())
    }

    /// Permissionless: refresh the mark (EMA of book basis around the
    /// index, bounded by oracle confidence) and accrue funding.
    /// Marks the keeper heartbeat that Desert Mode watches (the refresh
    /// needs a fresh oracle price, so it only lands while keepers run).
    /// Frozen in Desert Mode.
    pub fn update_mark_funding(mut ctx: Context<Crank>) -> Result<()> {
        let a = &mut ctx.accounts;
        if a.exchange.desert == 1 {
            return Ok(());
        }
        refresh_market(&mut a.market, &a.feed, &a.risk_market, &a.book)?;
        a.exchange.last_crank_slot = Clock::get()?.slot;
        emit!(MarkUpdated { market: a.market.key(), mark: a.market.mark, cum_funding: a.market.cum_funding });
        Ok(())
    }

    // ----- Liquidation waterfall -----

    /// Permissionless. Each call in a new slot while the target is
    /// unhealthy adds a confirmation; once the required count is reached:
    /// cancel the target's orders in this market, (1) close the needed size
    /// through the book within the price band, (2) let the liquidator take
    /// over any remainder at the index less a capped incentive, then
    /// (3) cover a bankrupt account from insurance and queue any rest for
    /// auto-deleveraging. Remaining accounts: (PerpMarket, MarketFeed,
    /// RiskMarket) for every other market either account is in.
    pub fn liquidate<'info>(mut ctx: Context<'info, Liquidate<'info>>, max_lots: u64) -> Result<()> {
        let slot_now = Clock::get()?.slot;
        let a = &mut ctx.accounts;
        require_keys_neq!(a.target.key(), a.liquidator_margin.key(), PerpError::SelfLiquidation);
        refresh_market(&mut a.market, &a.feed, &a.risk_market, &a.book)?;
        let this = market_view(&a.market, &a.feed, &a.risk_market)?;
        let mut views = load_views(a.exchange.key(), Some(this.index), ctx.remaining_accounts)?;
        views.push(this);
        let target_key = a.target.key();
        require!(!a.event_queue.load()?.has_maker(&target_key), PerpError::PendingFills);
        a.exchange.last_crank_slot = slot_now;

        let coll = Fp(a.target.collateral);
        let slots = a.target.slots();
        if !engine::is_liquidatable(coll, &slots, &views).map_err(views_err)? {
            a.target.liq_count = 0;
            emit!(LiquidationCheck { account: target_key, confirmations: 0, required: 0, healthy: true });
            return Ok(());
        }
        let need = engine::liq_confirmations(&slots, &views);
        if a.target.liq_count < need {
            if slot_now > a.target.liq_last_slot {
                a.target.liq_count += 1;
                a.target.liq_last_slot = slot_now;
            }
            emit!(LiquidationCheck { account: target_key, confirmations: a.target.liq_count, required: need, healthy: false });
            if a.target.liq_count < need {
                return Ok(());
            }
        }

        // The receipt: what the decision was based on, at both feeds.
        let ht = engine::health(coll, &slots, &views, engine::PriceKind::Trading).map_err(views_err)?;
        let hr = engine::health(coll, &slots, &views, engine::PriceKind::Reference).map_err(views_err)?;
        emit!(LiquidationReceipt {
            account: target_key,
            owner: a.target.owner,
            market: a.market.key(),
            slot: slot_now,
            unix_ts: Clock::get()?.unix_timestamp,
            trading_price: this.px.trading.raw(),
            reference_price: this.px.reference.raw(),
            mark_price: this.px.mark.raw(),
            deviation_bps: this.px.deviation_bps,
            equity_at_trading: ht.equity.raw(),
            maintenance_at_trading: ht.maintenance.raw(),
            margin_ratio_trading_bps: engine::margin_ratio_bps(&ht),
            equity_at_reference: hr.equity.raw(),
            maintenance_at_reference: hr.maintenance.raw(),
            margin_ratio_reference_bps: engine::margin_ratio_bps(&hr),
            unhealthy_at_trading: ht.is_liquidatable(),
            unhealthy_at_reference: hr.is_liquidatable(),
            dual_feed_required: views.iter().any(|v| v.px.diverging()),
            confirmations: a.target.liq_count,
            required: need,
        });

        let m = &a.market;
        let lot = Fp(m.lot_size);
        let tick = Fp(m.tick_size);
        let lp = LiquidationParams::default();
        let isolated = m.isolated == 1;
        let si = a.target.slot_index(m.index)?;
        let mut ts = a.target.slots[si].to_slot();
        require!(!ts.pos.base.is_zero(), PerpError::NothingToLiquidate);

        // Free the target's margin: cancel its resting orders here.
        let mut book = a.book.load_mut()?;
        for side in [OrderSide::Bid, OrderSide::Ask] {
            let ids: Vec<u64> = book.orders(side).iter().filter(|o| o.owner == target_key).map(|o| o.id).collect();
            for id in ids {
                let _ = book.cancel(side, id, target_key);
            }
        }
        ts.open_bids = Fp::ZERO;
        ts.open_asks = Fp::ZERO;

        let size = engine::liquidation_size(coll, &slots, &views, m.index, &lp).map_err(views_err)?;
        let mut lots = ceil_lots(size, lot)?.min(lots_of(ts.pos.base.abs().map_err(math_err)?, lot)?);
        if max_lots > 0 {
            lots = lots.min(max_lots);
        }
        let sign: i128 = if ts.pos.base.raw() > 0 { 1 } else { -1 };
        let close_side = if sign > 0 { OrderSide::Ask } else { OrderSide::Bid };
        let band = this.px.index().mul_up(Fp::from_bps(m.band_bps as i64)).map_err(math_err)?;
        let limit_fp = if sign > 0 { this.px.index().sub(band) } else { this.px.index().add(band) }.map_err(math_err)?;
        let limit_ticks = (limit_fp.raw() / tick.raw()).max(1) as u64;

        // (1) Through the book.
        let mut queue = a.event_queue.load_mut()?;
        require!(queue.free() >= book::MAX_MATCHES, PerpError::QueueFull);
        let r = book.match_taker(target_key, close_side, limit_ticks, lots);
        let old_pos = ts.pos;
        let mut tcoll = coll;
        let mut book_notional = Fp::ZERO;
        let mut pnl = Fp::ZERO;
        for f in &r.fills {
            let fp = tick.mul_int(f.price as i128).map_err(math_err)?;
            let q = lot.mul_int(f.size as i128).map_err(math_err)?;
            let d = engine::fill(&mut ts.pos, q.mul_int(-sign).map_err(math_err)?, fp, this.cum_funding).map_err(math_err)?;
            tcoll = tcoll.add(d).map_err(math_err)?;
            pnl = pnl.add(d).map_err(math_err)?;
            book_notional = book_notional.add(q.mul_up(fp).map_err(math_err)?).map_err(math_err)?;
            queue.push(FillEvent {
                maker: f.maker,
                taker: target_key,
                maker_order_id: f.maker_order_id,
                price: f.price,
                size: f.size,
                seq: 0,
                taker_side: close_side as u8,
                _pad: [0; 7],
            });
        }
        drop(queue);
        drop(book);
        let (fee_liq, fee_ins) = canary_math::margin::liquidation_fee_split(book_notional, &lp).map_err(math_err)?;
        tcoll = tcoll.sub(fee_liq).and_then(|c| c.sub(fee_ins)).map_err(math_err)?;

        // (2) Liquidator takeover of the remainder.
        let mut lcoll = Fp(a.liquidator_margin.collateral);
        let mut taken = 0u64;
        if r.remaining > 0 {
            let q = lot.mul_int(r.remaining as i128).map_err(math_err)?;
            let tp = engine::takeover_price(&this.px, sign, &lp, q).map_err(math_err)?;
            let d = engine::fill(&mut ts.pos, q.mul_int(-sign).map_err(math_err)?, tp, this.cum_funding).map_err(math_err)?;
            tcoll = tcoll.add(d).map_err(math_err)?;
            pnl = pnl.add(d).map_err(math_err)?;
            let lothers = a.liquidator_margin.slots.iter().any(|s| s.active == 1 && s.market != m.index);
            require!(if isolated { !lothers } else { a.liquidator_margin.isolated == 0 }, PerpError::Isolated);
            let li = a.liquidator_margin.slot_index(m.index)?;
            let mut ls = a.liquidator_margin.slots[li].to_slot();
            let lold = ls.pos;
            let ld = engine::fill(&mut ls.pos, q.mul_int(sign).map_err(math_err)?, tp, this.cum_funding).map_err(math_err)?;
            lcoll = lcoll.add(ld).map_err(math_err)?;
            pnl = pnl.add(ld).map_err(math_err)?;
            let mut lslots = a.liquidator_margin.slots();
            lslots[li] = ls;
            require!(engine::initial_ok(lcoll.add(fee_liq).map_err(math_err)?, &lslots, &views).map_err(views_err)?, PerpError::InsufficientCollateral);
            a.market.apply_oi(&lold, &ls.pos).map_err(math_err)?;
            a.liquidator_margin.slots[li].store(&ls);
            if isolated {
                a.liquidator_margin.isolated = a.liquidator_margin.slots[li].active;
            }
            taken = r.remaining;
        }
        lcoll = lcoll.add(fee_liq).map_err(math_err)?;
        a.market.apply_oi(&old_pos, &ts.pos).map_err(math_err)?;
        a.target.slots[si].store(&ts);
        if isolated {
            a.target.isolated = a.target.slots[si].active;
        }

        // (3) Insurance for a bankrupt account with nothing left to close.
        let e = &mut a.exchange;
        let mut insurance = Fp(e.insurance).add(fee_ins).map_err(math_err)?;
        let flat = a.target.slots.iter().all(|s| s.active == 0 || s.base == 0);
        let (mut used, mut rest) = (Fp::ZERO, Fp::ZERO);
        if flat && tcoll.is_neg() {
            (used, rest) = engine::absorb(tcoll, &mut insurance).map_err(math_err)?;
            tcoll = Fp::ZERO;
            if e.adl_deficit == 0 && rest.raw() > 0 {
                e.deficit_since_slot = slot_now;
            }
            e.adl_deficit = Fp(e.adl_deficit).add(rest).map_err(math_err)?.raw();
        }
        e.pnl_settled = Fp(e.pnl_settled).add(pnl).map_err(math_err)?.raw();
        // total_collateral moves by both accounts' changes; fees and the
        // insurance top-up are internal transfers.
        let d_target = tcoll.sub(coll).map_err(math_err)?;
        let d_liq = lcoll.sub(Fp(a.liquidator_margin.collateral)).map_err(math_err)?;
        e.total_collateral = Fp(e.total_collateral).add(d_target).and_then(|x| x.add(d_liq)).map_err(math_err)?.raw();
        e.insurance = insurance.raw();
        a.target.collateral = tcoll.raw();
        a.target.liq_count = 0;
        a.liquidator_margin.collateral = lcoll.raw();
        e.check_solvency(a.vault.amount)?;
        emit!(Liquidated {
            account: target_key,
            liquidator: a.liquidator_margin.key(),
            market: a.market.key(),
            via_book: r.filled,
            taken_over: taken,
            liquidator_fee: fee_liq.raw(),
            insurance_fee: fee_ins.raw(),
            insurance_used: used.raw(),
            adl_deficit_added: rest.raw(),
            index_is_reference: this.px.diverging(),
        });
        Ok(())
    }

    /// (4) Auto-deleveraging, only once insurance is exhausted: haircut the
    /// unrealized profit of a profitable position by up to the outstanding
    /// deficit. The keeper picks the highest `adl_score` (profit x leverage);
    /// scores are emitted so anyone can audit the ranking.
    pub fn auto_deleverage<'info>(mut ctx: Context<'info, Adl<'info>>) -> Result<()> {
        let a = &mut ctx.accounts;
        let e = &a.exchange;
        require!(e.adl_deficit > 0 && e.insurance == 0, PerpError::AdlNotNeeded);
        // Junior then senior protection tranches get the first chance.
        require!(Clock::get()?.slot >= e.deficit_since_slot + ADL_BACKSTOP_SLOTS, PerpError::BackstopWindow);
        let this = market_view(&a.market, &a.feed, &a.risk_market)?;
        let mut views = load_views(e.key(), Some(this.index), ctx.remaining_accounts)?;
        views.push(this);
        let si = a.counterparty.slot_index(a.market.index)?;
        let mut s = a.counterparty.slots[si].to_slot();
        let upnl = s.pos.upnl(this.px.mark).map_err(math_err)?;
        require!(upnl.raw() > 0, PerpError::AdlNotNeeded);
        let h = engine::health(Fp(a.counterparty.collateral), &a.counterparty.slots(), &views, engine::PriceKind::Mark).map_err(views_err)?;
        let score = canary_math::margin::adl_score(&s.pos, this.px.mark, h.equity).map_err(math_err)?;
        let cut = upnl.min(Fp(e.adl_deficit));
        // Raising the cost basis by `cut` lowers the position's PnL by `cut`.
        s.pos.quote = s.pos.quote.add(cut).map_err(math_err)?;
        a.counterparty.slots[si].store(&s);
        let e = &mut a.exchange;
        e.adl_deficit = Fp(e.adl_deficit).sub(cut).map_err(math_err)?.raw();
        // The haircut is charged against future realized PnL; count it as
        // settled so the solvency ledger stays balanced.
        e.pnl_settled = Fp(e.pnl_settled).add(cut).map_err(math_err)?.raw();
        emit!(Deleveraged { account: a.counterparty.key(), market: a.market.key(), haircut: cut.raw(), adl_score: score.raw(), deficit_left: e.adl_deficit });
        Ok(())
    }

    /// Anyone may add collateral to the insurance fund (the protection
    /// program's insurance hedge returns canary payouts this way).
    pub fn fund_insurance(ctx: Context<FundInsurance>, amount: u64) -> Result<()> {
        require!(amount > 0, PerpError::InvalidAmount);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.funder_collateral.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.funder.to_account_info(),
                },
            ),
            amount,
        )?;
        let e = &mut ctx.accounts.exchange;
        e.insurance = add(e.insurance, units(amount)?)?;
        e.check_solvency(ctx.accounts.vault.amount + amount)?;
        emit!(InsuranceFunded { amount, insurance: e.insurance });
        Ok(())
    }

    /// Permissionless: split accumulated trading fees between the insurance
    /// fund, the protection vault (auto-hedging budget) and keeper rewards.
    pub fn distribute_fees(ctx: Context<DistributeFees>) -> Result<()> {
        let e = &ctx.accounts.exchange;
        let pool = Fp(e.fee_pool);
        let part = |bps: u16| pool.mul_down(Fp::from_bps(bps as i64)).and_then(|x| x.to_units_down(DECIMALS));
        let to_prot = part(e.protection_share_bps).map_err(math_err)?;
        let to_keep = part(e.keeper_share_bps).map_err(math_err)?;
        let to_ins = pool.mul_down(Fp::from_bps(e.insurance_share_bps as i64)).map_err(math_err)?;
        let seeds: &[&[u8]] = &[b"exchange", &[e.bump]];
        for (to, amt) in [(&ctx.accounts.protection_fee_account, to_prot), (&ctx.accounts.keeper_fee_account, to_keep)] {
            if amt > 0 {
                token::transfer(
                    CpiContext::new_with_signer(
                        ctx.accounts.token_program.key(),
                        Transfer { from: ctx.accounts.vault.to_account_info(), to: to.to_account_info(), authority: ctx.accounts.exchange.to_account_info() },
                        &[seeds],
                    ),
                    amt,
                )?;
            }
        }
        let e = &mut ctx.accounts.exchange;
        let out = units(to_prot)?.add(units(to_keep)?).map_err(math_err)?;
        e.fee_pool = pool.sub(out).and_then(|x| x.sub(to_ins)).map_err(math_err)?.raw();
        e.insurance = Fp(e.insurance).add(to_ins).map_err(math_err)?.raw();
        e.check_solvency(ctx.accounts.vault.amount - to_prot - to_keep)?;
        emit!(FeesDistributed { insurance: to_ins.raw(), protection: to_prot, keepers: to_keep });
        Ok(())
    }

    // ----- Desert Mode -----

    /// Permissionless once no keeper crank has landed for
    /// `desert_after_slots`. Irreversible: from here the exchange is
    /// reduce-only and withdraw-only.
    pub fn trigger_desert_mode(ctx: Context<TriggerDesert>) -> Result<()> {
        let clock = Clock::get()?;
        let e = &mut ctx.accounts.exchange;
        require!(e.desert == 0, PerpError::DesertMode);
        require!(engine::desert_due(clock.slot, e.last_crank_slot, e.desert_after_slots), PerpError::KeepersAlive);
        e.desert = 1;
        e.desert_slot = clock.slot;
        e.desert_ts = clock.unix_timestamp;
        emit!(DesertModeTriggered { slot: clock.slot, last_crank_slot: e.last_crank_slot });
        Ok(())
    }

    /// Permissionless, once per market in Desert Mode: fix the settlement
    /// price at the reference TWAP over the last `DESERT_TWAP_SECS` of the
    /// oracle ring (the last mark if the ring is empty).
    pub fn settle_market_desert(ctx: Context<SettleDesert>) -> Result<()> {
        require!(ctx.accounts.exchange.desert == 1, PerpError::NotDesert);
        let m = &mut ctx.accounts.market;
        require!(m.settle_price == 0, PerpError::AlreadySettled);
        let twap = {
            let f = ctx.accounts.feed.load()?;
            f.reference_twap(f.health.last_ts, DESERT_TWAP_SECS)
        };
        let price = match twap {
            Some(p) if p > 0 => Fp(p as i128 * PRICE_TO_FP),
            _ => Fp(m.mark),
        };
        require!(price.raw() > 0, PerpError::StalePrice);
        m.settle_price = price.raw();
        emit!(MarketSettledDesert { market: m.key(), price: price.raw(), from_twap: twap.is_some() });
        Ok(())
    }

    /// Desert Mode exit, signed by the owner alone, no keeper or frontend
    /// needed: close every position at its market's settlement price and
    /// withdraw the whole balance. A bankrupt balance is covered by
    /// insurance, then recorded for auto-deleveraging. Remaining accounts:
    /// (PerpMarket, EventQueue) for every market the account is in.
    pub fn desert_exit<'info>(ctx: Context<'info, DesertExit<'info>>) -> Result<()> {
        let rem = ctx.remaining_accounts;
        require!(ctx.accounts.exchange.desert == 1, PerpError::NotDesert);
        require!(rem.len() % 2 == 0, PerpError::MissingMarketAccounts);
        let margin_key = ctx.accounts.margin.key();
        let exchange_key = ctx.accounts.exchange.key();
        let before = Fp(ctx.accounts.margin.collateral);
        let mut coll = before;
        let mut pnl = Fp::ZERO;
        for c in rem.chunks(2) {
            let mut market = Account::<PerpMarket>::try_from(&c[0])?;
            require_keys_eq!(market.exchange, exchange_key, PerpError::WrongExchange);
            require_keys_eq!(c[1].key(), market.event_queue, PerpError::MissingMarketAccounts);
            require!(!AccountLoader::<EventQueue>::try_from(&c[1])?.load()?.has_maker(&margin_key), PerpError::PendingFills);
            require!(market.settle_price > 0, PerpError::NotSettled);
            let a = &mut ctx.accounts.margin;
            let Some(si) = a.slots.iter().position(|s| s.active == 1 && s.market == market.index) else { continue };
            let mut s = a.slots[si].to_slot();
            let old = s.pos;
            let d = engine::desert_close(&mut s, Fp(market.settle_price), Fp(market.cum_funding)).map_err(math_err)?;
            market.apply_oi(&old, &s.pos).map_err(math_err)?;
            a.slots[si].store(&s);
            coll = coll.add(d).map_err(math_err)?;
            pnl = pnl.add(d).map_err(math_err)?;
            market.exit(&crate::ID)?;
        }
        require!(ctx.accounts.margin.slots.iter().all(|s| s.active == 0), PerpError::MissingMarketAccounts);

        let mut insurance = Fp(ctx.accounts.exchange.insurance);
        let (used, rest) = engine::absorb(coll, &mut insurance).map_err(math_err)?;
        if coll.is_neg() {
            coll = Fp::ZERO;
        }
        let vault_amount = ctx.accounts.vault.amount;
        let amount = coll.to_units_down(DECIMALS).map_err(math_err)?.min(vault_amount);
        if amount > 0 {
            let seeds: &[&[u8]] = &[b"exchange", &[ctx.accounts.exchange.bump]];
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    Transfer {
                        from: ctx.accounts.vault.to_account_info(),
                        to: ctx.accounts.owner_collateral.to_account_info(),
                        authority: ctx.accounts.exchange.to_account_info(),
                    },
                    &[seeds],
                ),
                amount,
            )?;
        }
        let paid = units(amount)?;
        coll = coll.sub(paid).map_err(math_err)?;
        let a = &mut ctx.accounts.margin;
        a.collateral = coll.raw();
        a.isolated = 0;
        a.liq_count = 0;
        let slot = Clock::get()?.slot;
        let e = &mut ctx.accounts.exchange;
        if e.adl_deficit == 0 && rest.raw() > 0 {
            e.deficit_since_slot = slot;
        }
        e.adl_deficit = Fp(e.adl_deficit).add(rest).map_err(math_err)?.raw();
        e.insurance = insurance.raw();
        e.total_collateral = Fp(e.total_collateral).add(coll.sub(before).map_err(math_err)?).map_err(math_err)?.raw();
        e.pnl_settled = Fp(e.pnl_settled).add(pnl).map_err(math_err)?.raw();
        e.check_solvency(vault_amount - amount)?;
        emit!(DesertExited { account: margin_key, pnl: pnl.raw(), paid: amount, insurance_used: used.raw(), deficit_added: rest.raw() });
        Ok(())
    }

    // ----- Clearing waterfall -----

    /// Anyone may pay down bad debt awaiting auto-deleveraging. The
    /// protection vault's junior, then senior, tranche backstops through
    /// this before ADL may touch profitable traders.
    pub fn repay_deficit(ctx: Context<FundInsurance>, amount: u64) -> Result<()> {
        let amt = units(amount)?;
        require!(amount > 0 && amt.raw() <= ctx.accounts.exchange.adl_deficit, PerpError::InvalidAmount);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.funder_collateral.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.funder.to_account_info(),
                },
            ),
            amount,
        )?;
        let e = &mut ctx.accounts.exchange;
        e.adl_deficit = Fp(e.adl_deficit).sub(amt).map_err(math_err)?.raw();
        e.check_solvency(ctx.accounts.vault.amount + amount)?;
        emit!(DeficitRepaid { by: ctx.accounts.funder.key(), amount, deficit_left: e.adl_deficit });
        Ok(())
    }

    // ----- Solvency proof -----

    /// A staked keeper posts the Merkle root of every margin account's
    /// equity and every protection LP position (leaf = sha256(0x00 | kind |
    /// account | owner | amount i128 LE) in collateral base units, node =
    /// sha256(0x01 | left | right); see client/merkle.ts) and the total
    /// margin liabilities in base units. The vault balance and the on-chain
    /// ledger are recorded here, read from chain, so the collateral side is
    /// never self-reported.
    pub fn post_solvency_root(ctx: Context<PostRoot>, root: [u8; 32], n_accounts: u32, liabilities: i128, snapshot_slot: u64) -> Result<()> {
        let k = oracle_aggregator::parse_keeper(ctx.accounts.keeper.owner, &ctx.accounts.keeper.try_borrow_data()?).ok_or(error!(PerpError::NotKeeper))?;
        require_keys_eq!(k.owner, ctx.accounts.publisher.key(), PerpError::NotKeeper);
        require!(k.stake > 0 && k.unstake_at == 0, PerpError::NotKeeper);
        let clock = Clock::get()?;
        require!(snapshot_slot <= clock.slot && liabilities >= 0, PerpError::InvalidConfig);
        let e = &ctx.accounts.exchange;
        let r = &mut ctx.accounts.solvency;
        require!(snapshot_slot >= r.snapshot_slot, PerpError::InvalidConfig);
        r.exchange = e.key();
        r.root = root;
        r.n_accounts = n_accounts;
        r.liabilities = liabilities;
        r.vault_balance = ctx.accounts.vault.amount;
        r.insurance = e.insurance;
        r.fee_pool = e.fee_pool;
        r.adl_deficit = e.adl_deficit;
        r.snapshot_slot = snapshot_slot;
        r.posted_slot = clock.slot;
        r.posted_ts = clock.unix_timestamp;
        r.publisher = ctx.accounts.publisher.key();
        r.seq += 1;
        r.bump = ctx.bumps.solvency;
        emit!(SolvencyRootPosted { root, n_accounts, liabilities, vault_balance: r.vault_balance, snapshot_slot, seq: r.seq });
        Ok(())
    }

    // ----- Bonded markets -----

    /// Permissionless: re-price the listing bond at the market's current
    /// canary odds. A bonded market whose bond falls short is reduce-only
    /// until topped up and checked again.
    pub fn check_bond(ctx: Context<CheckBond>) -> Result<()> {
        let m = &ctx.accounts.market;
        require!(m.isolated == 1, PerpError::InvalidConfig);
        let required = {
            let ro = &ctx.accounts.risk_oracle;
            let data = ro.try_borrow_data()?;
            bond_required(&ctx.accounts.exchange, ro.owner, &data, &m.feed, &m.risk_market)?
        };
        let m = &mut ctx.accounts.market;
        m.bond_short = (m.bond < required) as u8;
        emit!(BondChecked { market: m.key(), bond: m.bond, required, short: m.bond_short == 1 });
        Ok(())
    }

    pub fn top_up_bond(ctx: Context<TopUpBond>, amount: u64) -> Result<()> {
        require!(amount > 0, PerpError::InvalidAmount);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.funder_collateral.to_account_info(),
                    to: ctx.accounts.bond_vault.to_account_info(),
                    authority: ctx.accounts.funder.to_account_info(),
                },
            ),
            amount,
        )?;
        let m = &mut ctx.accounts.market;
        m.bond = m.bond.checked_add(amount).ok_or(error!(PerpError::MathOverflow))?;
        emit!(BondChecked { market: m.key(), bond: m.bond, required: 0, short: m.bond_short == 1 });
        Ok(())
    }

    /// Signed by the keeper registry after a passed stake vote: move part of
    /// a bonded market's bond into the insurance fund and make the market
    /// reduce-only.
    pub fn slash_market_bond(ctx: Context<SlashBond>, amount: u64) -> Result<()> {
        let (registry, _) = Pubkey::find_program_address(&[b"registry"], &KEEPER_REGISTRY_ID);
        require_keys_eq!(ctx.accounts.registry.key(), registry, PerpError::NotRegistry);
        let m = &ctx.accounts.market;
        let amount = amount.min(m.bond);
        require!(amount > 0, PerpError::InvalidAmount);
        let index = m.index.to_le_bytes();
        let seeds: &[&[u8]] = &[b"market", &index, &[m.bump]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.bond_vault.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.market.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        let m = &mut ctx.accounts.market;
        m.bond -= amount;
        m.bond_short = 1;
        let e = &mut ctx.accounts.exchange;
        e.insurance = add(e.insurance, units(amount)?)?;
        e.check_solvency(ctx.accounts.vault.amount + amount)?;
        emit!(BondSlashed { market: m.key(), amount, bond_left: m.bond });
        Ok(())
    }
}

// ----- Helpers -----

fn units(amount: u64) -> Result<Fp> {
    Fp::from_units(amount, DECIMALS).map_err(math_err)
}

fn add(a: i128, b: Fp) -> Result<i128> {
    a.checked_add(b.raw()).ok_or(error!(PerpError::MathOverflow))
}

fn math_err(e: MathError) -> Error {
    match e {
        MathError::Insolvent => error!(PerpError::Insolvent),
        _ => error!(PerpError::MathOverflow),
    }
}

/// Health functions return InvalidInput when a held market's view is missing.
fn views_err(e: MathError) -> Error {
    match e {
        MathError::InvalidInput => error!(PerpError::MissingMarketAccounts),
        e => math_err(e),
    }
}

fn setup_market<'info>(
    e: &mut Account<'info, Exchange>,
    m: &mut Account<'info, PerpMarket>,
    feed: &AccountLoader<'info, MarketFeed>,
    risk_market: &Account<'info, RiskMarket>,
    book: &AccountLoader<'info, OrderBook>,
    event_queue: &AccountLoader<'info, EventQueue>,
    args: &InitMarketArgs,
    bump: u8,
) -> Result<()> {
    require!(args.im_bps > args.mm_bps && args.mm_bps > 0, PerpError::InvalidConfig);
    require!(args.taker_fee_bps <= 100 && args.band_bps > 0 && args.band_bps <= 2_000, PerpError::InvalidConfig);
    require!(args.tick_size > 0 && args.lot_size > 0 && args.max_price_age_secs > 0, PerpError::InvalidConfig);
    require_keys_eq!(risk_market.feed, feed.key(), PerpError::InvalidConfig);
    require!(e.desert == 0, PerpError::DesertMode);
    m.exchange = e.key();
    m.index = e.n_markets;
    m.feed = feed.key();
    m.risk_market = risk_market.key();
    m.book = book.key();
    m.event_queue = event_queue.key();
    m.tick_size = args.tick_size;
    m.lot_size = args.lot_size;
    m.im_weight = Fp::from_bps(args.im_bps as i64).raw();
    m.mm_weight = Fp::from_bps(args.mm_bps as i64).raw();
    m.taker_fee = Fp::from_bps(args.taker_fee_bps as i64).raw();
    m.band_bps = args.band_bps;
    m.max_price_age_secs = args.max_price_age_secs;
    m.funding_last_ts = Clock::get()?.unix_timestamp;
    m.bump = bump;
    book.load_init()?.market = m.key();
    event_queue.load_init()?.market = m.key();
    e.n_markets += 1;
    emit!(MarketCreated { market: m.key(), index: m.index, feed: m.feed });
    Ok(())
}

/// The listing bond for a market at its risk oracle's current canary odds.
fn bond_required(e: &Exchange, owner: &Pubkey, data: &[u8], feed: &Pubkey, risk_market: &Pubkey) -> Result<u64> {
    let o = canary_risk_oracle::read(owner.as_ref(), data).map_err(|_| error!(PerpError::BadRiskOracle))?;
    require!(o.feed == feed.to_bytes() && o.risk_market == risk_market.to_bytes(), PerpError::BadRiskOracle);
    require!(!o.is_stale(Clock::get()?.slot, BOND_ORACLE_MAX_SLOTS) && o.slot > 0, PerpError::BadRiskOracle);
    // No live canary grid: price the listing as a certain failure.
    let odds = if o.n_thresholds > 0 && o.n_horizons > 0 { o.odds_bps[0][o.n_horizons as usize - 1] } else { 10_000 };
    Ok(engine::required_bond(e.base_bond, odds, e.bond_odds_mult_bps))
}

/// No account in `margin` may have a matched fill waiting in any of the
/// markets' queues. `triples` are (PerpMarket, MarketFeed, RiskMarket).
fn require_no_pending<'info>(margin: Pubkey, triples: &'info [AccountInfo<'info>], queues: &'info [AccountInfo<'info>]) -> Result<()> {
    for (c, q) in triples.chunks(3).zip(queues) {
        let market = Account::<PerpMarket>::try_from(&c[0])?;
        require_keys_eq!(q.key(), market.event_queue, PerpError::MissingMarketAccounts);
        require!(!AccountLoader::<EventQueue>::try_from(q)?.load()?.has_maker(&margin), PerpError::PendingFills);
    }
    Ok(())
}

fn lots_of(base: Fp, lot: Fp) -> Result<u64> {
    Ok((base.raw() / lot.raw()).max(0) as u64)
}

fn ceil_lots(base: Fp, lot: Fp) -> Result<u64> {
    Ok(canary_math::fixed::ceil_div(base.raw(), lot.raw()).max(0) as u64)
}

fn rest(book: &mut OrderBook, slot: &mut Slot, side: OrderSide, owner: Pubkey, args: &PlaceArgs, lots: u64, lot: Fp) -> Result<()> {
    book.insert(side, owner, args.price, lots, args.client_id, args.reduce_only).map_err(|e| match e {
        book::BookError::Full => error!(PerpError::BookFull),
        book::BookError::WouldCross => error!(PerpError::WouldCross),
        book::BookError::NotFound => error!(PerpError::OrderNotFound),
    })?;
    let q = lot.mul_int(lots as i128).map_err(math_err)?;
    match side {
        OrderSide::Bid => slot.open_bids = slot.open_bids.add(q).map_err(math_err)?,
        OrderSide::Ask => slot.open_asks = slot.open_asks.add(q).map_err(math_err)?,
    }
    Ok(())
}

fn price_ctx(market: &PerpMarket, feed: &MarketFeed, risk: &RiskMarket) -> Result<(PriceCtx, Fp)> {
    let now = Clock::get()?.unix_timestamp;
    let h = &feed.health;
    require!(h.last_ts > 0 && now - h.last_ts <= market.max_price_age_secs, PerpError::StalePrice);
    require!(h.trading > 0 && h.reference > 0, PerpError::StalePrice);
    let mut px = PriceCtx {
        trading: Fp(h.trading as i128 * PRICE_TO_FP),
        reference: Fp(h.reference as i128 * PRICE_TO_FP),
        deviation_bps: h.deviation_bps,
        state: risk.risk_state(),
        mark: Fp::ZERO,
    };
    let conf = px.trading.mul_up(Fp::from_bps(h.conf_bps as i64)).map_err(math_err)?;
    // Mark = current index + the mark's offset from the index at the last
    // refresh, bounded by confidence, so it is always anchored on the
    // (failover-aware) index.
    let p = MarkParams::default();
    let band = conf.mul_down(p.conf_mult).map_err(math_err)?.max(px.index().mul_down(p.min_band).map_err(math_err)?);
    let idx = px.index();
    px.mark = idx
        .add(Fp(market.mark_basis))
        .map_err(math_err)?
        .clamp(idx.sub(band).map_err(math_err)?, idx.add(band).map_err(math_err)?);
    Ok((px, conf))
}

fn market_view(market: &PerpMarket, feed: &AccountLoader<MarketFeed>, risk: &RiskMarket) -> Result<MarketView> {
    let f = feed.load()?;
    let (px, _) = price_ctx(market, &f, risk)?;
    let l = risk.raw_limits();
    Ok(MarketView {
        index: market.index,
        px,
        im_weight: Fp(market.im_weight),
        mm_weight: Fp(market.mm_weight),
        max_leverage: Fp(l.max_leverage),
        margin_mult: Fp(l.margin_mult),
        oi_cap: Fp(l.oi_cap),
        account_cap: Fp(l.account_cap),
        reduce_only: l.reduce_only,
        cum_funding: Fp(market.cum_funding),
    })
}

/// Update the mark's book basis and accrue funding for one market.
fn refresh_market(m: &mut PerpMarket, feed: &AccountLoader<MarketFeed>, risk: &RiskMarket, book: &AccountLoader<OrderBook>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let (px, conf) = {
        let f = feed.load()?;
        price_ctx(m, &f, risk)?
    };
    let mid = book.load()?.mid().map(|t| Fp(m.tick_size).mul_int(t as i128)).transpose().map_err(math_err)?;
    let mut ms = MarkState { ema_basis: Fp(m.ema_basis), mark: Fp(m.mark), ema_mark: Fp(m.ema_mark), last_mid_ts: m.last_mid_ts };
    let index = px.index();
    // Mark = median(index + book basis EMA, book mid, independent reference),
    // capped against its EMA and bounded by the oracle band (canary_math::mark).
    let mark = ms.update(index, conf, mid, Some(px.reference), now, &MarkParams::default()).map_err(math_err)?;
    let mut fs = FundingState { cumulative: Fp(m.cum_funding), last_ts: m.funding_last_ts, ema_premium: Fp(m.ema_premium) };
    fs.accrue(mark, index, now, &FundingParams::default()).map_err(math_err)?;
    m.ema_basis = ms.ema_basis.raw();
    m.mark = mark.raw();
    m.ema_mark = ms.ema_mark.raw();
    m.last_mid_ts = ms.last_mid_ts;
    m.mark_basis = mark.sub(index).map_err(math_err)?.raw();
    m.cum_funding = fs.cumulative.raw();
    m.funding_last_ts = fs.last_ts;
    m.ema_premium = fs.ema_premium.raw();
    Ok(())
}

/// Parse (PerpMarket, MarketFeed, RiskMarket) triples.
fn load_views<'info>(exchange: Pubkey, skip: Option<u16>, rem: &'info [AccountInfo<'info>]) -> Result<Vec<MarketView>> {
    require!(rem.len() % 3 == 0, PerpError::MissingMarketAccounts);
    let mut out = Vec::with_capacity(rem.len() / 3);
    for c in rem.chunks(3) {
        let market = Account::<PerpMarket>::try_from(&c[0])?;
        require_keys_eq!(market.exchange, exchange, PerpError::WrongExchange);
        if Some(market.index) == skip {
            continue;
        }
        require_keys_eq!(c[1].key(), market.feed, PerpError::MissingMarketAccounts);
        require_keys_eq!(c[2].key(), market.risk_market, PerpError::MissingMarketAccounts);
        let feed = AccountLoader::<MarketFeed>::try_from(&c[1])?;
        let risk = Account::<RiskMarket>::try_from(&c[2])?;
        out.push(market_view(&market, &feed, &risk)?);
    }
    Ok(out)
}

// ----- Accounts -----

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitExchangeArgs {
    pub protection_fee_account: Pubkey,
    pub keeper_fee_account: Pubkey,
    pub insurance_share_bps: u16,
    pub protection_share_bps: u16,
    pub keeper_share_bps: u16,
    /// Slots without a keeper crank before anyone may trigger Desert Mode
    /// (0 disables it).
    pub desert_after_slots: u64,
    /// Minimum listing bond for a permissionless market, collateral base units.
    pub base_bond: u64,
    /// Extra bond per unit of canary odds, in bps of the base bond
    /// (100 000 = ten extra base bonds at certain failure).
    pub bond_odds_mult_bps: u32,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitMarketArgs {
    /// Price tick, raw 1e12 fixed point quote per base.
    pub tick_size: i128,
    /// Size lot, raw 1e12 fixed point base.
    pub lot_size: i128,
    pub im_bps: u32,
    pub mm_bps: u32,
    pub taker_fee_bps: u32,
    /// Orders must be within this distance of the oracle index.
    pub band_bps: u32,
    pub max_price_age_secs: i64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct PlaceArgs {
    /// 0 bid, 1 ask.
    pub side: u8,
    /// 0 limit, 1 market, 2 post-only, 3 IOC.
    pub order_type: u8,
    /// Limit price in ticks (worst acceptable price for market orders).
    pub price: u64,
    /// Size in lots.
    pub size: u64,
    pub client_id: u64,
    pub reduce_only: bool,
}

#[account]
#[derive(InitSpace)]
pub struct Exchange {
    pub admin: Pubkey,
    pub collateral_mint: Pubkey,
    pub vault: Pubkey,
    pub protection_fee_account: Pubkey,
    pub keeper_fee_account: Pubkey,
    pub insurance: i128,
    pub fee_pool: i128,
    /// Algebraic sum of all margin account collateral.
    pub total_collateral: i128,
    /// Bad debt beyond the insurance fund, awaiting auto-deleveraging.
    pub adl_deficit: i128,
    pub n_markets: u16,
    pub insurance_share_bps: u16,
    pub protection_share_bps: u16,
    pub keeper_share_bps: u16,
    pub bump: u8,
    /// 1 once Desert Mode is triggered. At byte `DESERT_FLAG_OFFSET`.
    pub desert: u8,
    pub desert_slot: u64,
    pub desert_ts: i64,
    /// Last slot a keeper crank landed (mark and funding refresh or a
    /// liquidation, both of which need a fresh oracle price).
    pub last_crank_slot: u64,
    pub desert_after_slots: u64,
    /// Net trading PnL and funding credited to collateral (see the solvency
    /// note in the crate docs).
    pub pnl_settled: i128,
    /// Slot the current bad debt first appeared.
    pub deficit_since_slot: u64,
    pub base_bond: u64,
    pub bond_odds_mult_bps: u32,
}

impl Exchange {
    /// Claims on the vault never exceed its balance (plus the recorded
    /// deficit that auto-deleveraging is removing from profitable PnL).
    pub fn check_solvency(&self, vault_amount: u64) -> Result<()> {
        let held = units(vault_amount)?.add(Fp(self.adl_deficit)).map_err(math_err)?;
        let owed = Fp(self.total_collateral)
            .sub(Fp(self.pnl_settled))
            .and_then(|x| x.add(Fp(self.insurance)))
            .and_then(|x| x.add(Fp(self.fee_pool)))
            .map_err(math_err)?;
        require!(owed <= held && self.insurance >= 0 && self.fee_pool >= 0 && self.adl_deficit >= 0, PerpError::Insolvent);
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct PerpMarket {
    pub exchange: Pubkey,
    pub feed: Pubkey,
    pub risk_market: Pubkey,
    pub book: Pubkey,
    pub event_queue: Pubkey,
    pub index: u16,
    pub tick_size: i128,
    pub lot_size: i128,
    pub im_weight: i128,
    pub mm_weight: i128,
    pub taker_fee: i128,
    pub band_bps: u32,
    pub max_price_age_secs: i64,
    pub ema_basis: i128,
    pub mark: i128,
    pub cum_funding: i128,
    pub funding_last_ts: i64,
    /// EMA of the mark, for the per-update move cap.
    pub ema_mark: i128,
    /// Unix seconds of the last refresh that saw a two-sided book.
    pub last_mid_ts: i64,
    /// Mark minus index at the last refresh.
    pub mark_basis: i128,
    /// EMA of the sampled funding premium.
    pub ema_premium: i128,
    pub oi_long: i128,
    pub oi_short: i128,
    pub volume: u128,
    pub bump: u8,
    /// Desert Mode settlement price (0 until settled).
    pub settle_price: i128,
    /// Bonded markets: isolated margin, the listing bond and its vault.
    pub isolated: u8,
    /// 1 when the bond is below what the current canary odds require.
    pub bond_short: u8,
    pub bond: u64,
    pub deployer: Pubkey,
    pub bond_vault: Pubkey,
    /// Notional OI cap for this asset (0 = only the risk controller's cap).
    pub max_oi_notional: i128,
}

impl PerpMarket {
    /// OI = sum of long bases and sum of short bases.
    pub fn apply_oi(&mut self, old: &Position, new: &Position) -> canary_math::MResult<()> {
        let (mut l, mut s) = (Fp(self.oi_long), Fp(self.oi_short));
        if old.base.raw() > 0 { l = l.sub(old.base)?; } else { s = s.add(old.base)?; }
        if new.base.raw() > 0 { l = l.add(new.base)?; } else { s = s.sub(new.base)?; }
        self.oi_long = l.raw();
        self.oi_short = s.raw();
        Ok(())
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, InitSpace)]
pub struct SlotData {
    pub market: u16,
    pub active: u8,
    pub base: i128,
    pub quote: i128,
    pub last_cum_funding: i128,
    pub open_bids: i128,
    pub open_asks: i128,
}

impl SlotData {
    pub fn to_slot(&self) -> Slot {
        Slot {
            market: self.market,
            active: self.active == 1,
            pos: Position { market: self.market, base: Fp(self.base), quote: Fp(self.quote), last_cum_funding: Fp(self.last_cum_funding) },
            open_bids: Fp(self.open_bids),
            open_asks: Fp(self.open_asks),
        }
    }

    pub fn store(&mut self, s: &Slot) {
        self.base = s.pos.base.raw();
        self.quote = s.pos.quote.raw();
        self.last_cum_funding = s.pos.last_cum_funding.raw();
        self.open_bids = s.open_bids.raw();
        self.open_asks = s.open_asks.raw();
        // Free the slot once flat with no orders.
        self.active = (self.base != 0 || self.open_bids != 0 || self.open_asks != 0) as u8;
    }
}

#[account]
#[derive(InitSpace)]
pub struct MarginAccount {
    pub owner: Pubkey,
    pub exchange: Pubkey,
    pub collateral: i128,
    pub slots: [SlotData; MAX_SLOTS],
    pub liq_count: u8,
    pub liq_last_slot: u64,
    pub bump: u8,
    /// 1 while the account holds an isolated (bonded) market.
    pub isolated: u8,
}

impl MarginAccount {
    pub fn slots(&self) -> [Slot; MAX_SLOTS] {
        let mut out = [Slot::default(); MAX_SLOTS];
        for (o, s) in out.iter_mut().zip(self.slots.iter()) {
            *o = s.to_slot();
        }
        out
    }

    /// The slot for `market`, allocating a free one if needed.
    pub fn slot_index(&mut self, market: u16) -> Result<usize> {
        if let Some(i) = self.slots.iter().position(|s| s.active == 1 && s.market == market) {
            return Ok(i);
        }
        let i = self.slots.iter().position(|s| s.active == 0).ok_or(error!(PerpError::TooManyMarkets))?;
        self.slots[i] = SlotData { market, active: 1, ..Default::default() };
        Ok(i)
    }
}

#[account]
#[derive(InitSpace)]
pub struct SolvencyRoot {
    pub exchange: Pubkey,
    pub root: [u8; 32],
    pub n_accounts: u32,
    /// Sum of positive margin equities in the tree, collateral base units.
    pub liabilities: i128,
    /// Vault token balance read on chain when posted.
    pub vault_balance: u64,
    pub insurance: i128,
    pub fee_pool: i128,
    pub adl_deficit: i128,
    pub snapshot_slot: u64,
    pub posted_slot: u64,
    pub posted_ts: i64,
    pub publisher: Pubkey,
    pub seq: u64,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct InitExchange<'info> {
    #[account(init, payer = admin, space = 8 + Exchange::INIT_SPACE, seeds = [b"exchange"], bump)]
    pub exchange: Box<Account<'info, Exchange>>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = admin, seeds = [b"vault", exchange.key().as_ref()], bump, token::mint = collateral_mint, token::authority = exchange)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct InitMarket<'info> {
    #[account(mut, has_one = admin)]
    pub exchange: Box<Account<'info, Exchange>>,
    #[account(init, payer = admin, space = 8 + PerpMarket::INIT_SPACE, seeds = [b"market", exchange.n_markets.to_le_bytes().as_ref()], bump)]
    pub market: Box<Account<'info, PerpMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
    /// Pre-allocated by the client (too large for CPI init).
    #[account(zero)]
    pub book: AccountLoader<'info, OrderBook>,
    #[account(zero)]
    pub event_queue: AccountLoader<'info, EventQueue>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CreateMargin<'info> {
    pub exchange: Box<Account<'info, Exchange>>,
    #[account(init, payer = owner, space = 8 + MarginAccount::INIT_SPACE, seeds = [b"margin", exchange.key().as_ref(), owner.key().as_ref()], bump)]
    pub margin: Box<Account<'info, MarginAccount>>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut, has_one = vault)]
    pub exchange: Box<Account<'info, Exchange>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, has_one = exchange, seeds = [b"margin", exchange.key().as_ref(), margin.owner.as_ref()], bump = margin.bump)]
    pub margin: Box<Account<'info, MarginAccount>>,
    #[account(mut, token::mint = exchange.collateral_mint, token::authority = owner)]
    pub owner_collateral: Box<Account<'info, TokenAccount>>,
    /// Anyone may top up any account.
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut, has_one = vault)]
    pub exchange: Box<Account<'info, Exchange>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, has_one = exchange, has_one = owner)]
    pub margin: Box<Account<'info, MarginAccount>>,
    #[account(mut, token::mint = exchange.collateral_mint)]
    pub owner_collateral: Box<Account<'info, TokenAccount>>,
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct PlaceOrder<'info> {
    #[account(mut, has_one = vault)]
    pub exchange: Box<Account<'info, Exchange>>,
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, has_one = exchange, has_one = feed, has_one = risk_market, has_one = book, has_one = event_queue)]
    pub market: Box<Account<'info, PerpMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
    #[account(mut)]
    pub book: AccountLoader<'info, OrderBook>,
    #[account(mut)]
    pub event_queue: AccountLoader<'info, EventQueue>,
    #[account(mut, has_one = exchange, has_one = owner)]
    pub margin: Box<Account<'info, MarginAccount>>,
    pub owner: Signer<'info>,
}

#[derive(Accounts)]
pub struct CancelOrder<'info> {
    #[account(has_one = book)]
    pub market: Box<Account<'info, PerpMarket>>,
    #[account(mut)]
    pub book: AccountLoader<'info, OrderBook>,
    #[account(mut, has_one = owner, constraint = margin.exchange == market.exchange)]
    pub margin: Box<Account<'info, MarginAccount>>,
    pub owner: Signer<'info>,
}

#[derive(Accounts)]
pub struct ConsumeEvents<'info> {
    #[account(mut, has_one = vault)]
    pub exchange: Box<Account<'info, Exchange>>,
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, has_one = exchange, has_one = event_queue)]
    pub market: Box<Account<'info, PerpMarket>>,
    #[account(mut)]
    pub event_queue: AccountLoader<'info, EventQueue>,
}

#[derive(Accounts)]
pub struct Crank<'info> {
    #[account(mut)]
    pub exchange: Box<Account<'info, Exchange>>,
    #[account(mut, has_one = exchange, has_one = feed, has_one = risk_market, has_one = book)]
    pub market: Box<Account<'info, PerpMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
    pub book: AccountLoader<'info, OrderBook>,
}

#[derive(Accounts)]
pub struct Liquidate<'info> {
    #[account(mut, has_one = vault)]
    pub exchange: Box<Account<'info, Exchange>>,
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, has_one = exchange, has_one = feed, has_one = risk_market, has_one = book, has_one = event_queue)]
    pub market: Box<Account<'info, PerpMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
    #[account(mut)]
    pub book: AccountLoader<'info, OrderBook>,
    #[account(mut)]
    pub event_queue: AccountLoader<'info, EventQueue>,
    #[account(mut, has_one = exchange)]
    pub target: Box<Account<'info, MarginAccount>>,
    #[account(mut, has_one = exchange, constraint = liquidator_margin.owner == liquidator.key())]
    pub liquidator_margin: Box<Account<'info, MarginAccount>>,
    pub liquidator: Signer<'info>,
}

#[derive(Accounts)]
pub struct Adl<'info> {
    #[account(mut)]
    pub exchange: Box<Account<'info, Exchange>>,
    #[account(has_one = exchange, has_one = feed, has_one = risk_market)]
    pub market: Box<Account<'info, PerpMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
    #[account(mut, has_one = exchange)]
    pub counterparty: Box<Account<'info, MarginAccount>>,
}

#[derive(Accounts)]
pub struct FundInsurance<'info> {
    #[account(mut, has_one = vault)]
    pub exchange: Box<Account<'info, Exchange>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = exchange.collateral_mint, token::authority = funder)]
    pub funder_collateral: Box<Account<'info, TokenAccount>>,
    pub funder: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct DistributeFees<'info> {
    #[account(mut, has_one = vault, has_one = protection_fee_account, has_one = keeper_fee_account)]
    pub exchange: Box<Account<'info, Exchange>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub protection_fee_account: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub keeper_fee_account: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(args: InitMarketArgs)]
pub struct CreateBonded<'info> {
    #[account(mut)]
    pub exchange: Box<Account<'info, Exchange>>,
    #[account(init, payer = deployer, space = 8 + PerpMarket::INIT_SPACE, seeds = [b"market", exchange.n_markets.to_le_bytes().as_ref()], bump)]
    pub market: Box<Account<'info, PerpMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
    /// CHECK: owner, discriminator, version, feed and risk market are
    /// verified by `canary_risk_oracle::read` in `bond_required`.
    pub risk_oracle: UncheckedAccount<'info>,
    #[account(zero)]
    pub book: AccountLoader<'info, OrderBook>,
    #[account(zero)]
    pub event_queue: AccountLoader<'info, EventQueue>,
    #[account(address = exchange.collateral_mint)]
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = deployer, seeds = [b"bond", market.key().as_ref()], bump, token::mint = collateral_mint, token::authority = market)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = exchange.collateral_mint, token::authority = deployer)]
    pub deployer_collateral: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub deployer: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CheckBond<'info> {
    pub exchange: Box<Account<'info, Exchange>>,
    #[account(mut, has_one = exchange)]
    pub market: Box<Account<'info, PerpMarket>>,
    /// CHECK: verified by `canary_risk_oracle::read` in `bond_required`.
    pub risk_oracle: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct TopUpBond<'info> {
    #[account(mut, has_one = bond_vault)]
    pub market: Box<Account<'info, PerpMarket>>,
    #[account(mut)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = bond_vault.mint, token::authority = funder)]
    pub funder_collateral: Box<Account<'info, TokenAccount>>,
    pub funder: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct SlashBond<'info> {
    #[account(mut, has_one = vault)]
    pub exchange: Box<Account<'info, Exchange>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, has_one = exchange, has_one = bond_vault)]
    pub market: Box<Account<'info, PerpMarket>>,
    #[account(mut)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    /// The keeper registry's registry PDA, signing through CPI.
    pub registry: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct TriggerDesert<'info> {
    #[account(mut)]
    pub exchange: Box<Account<'info, Exchange>>,
}

#[derive(Accounts)]
pub struct SettleDesert<'info> {
    pub exchange: Box<Account<'info, Exchange>>,
    #[account(mut, has_one = exchange, has_one = feed)]
    pub market: Box<Account<'info, PerpMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
}

#[derive(Accounts)]
pub struct DesertExit<'info> {
    #[account(mut, has_one = vault)]
    pub exchange: Box<Account<'info, Exchange>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, has_one = exchange, has_one = owner)]
    pub margin: Box<Account<'info, MarginAccount>>,
    #[account(mut, token::mint = exchange.collateral_mint)]
    pub owner_collateral: Box<Account<'info, TokenAccount>>,
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct PostRoot<'info> {
    #[account(has_one = vault)]
    pub exchange: Box<Account<'info, Exchange>>,
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed, payer = publisher, space = 8 + SolvencyRoot::INIT_SPACE, seeds = [b"solvency", exchange.key().as_ref()], bump)]
    pub solvency: Box<Account<'info, SolvencyRoot>>,
    /// CHECK: a keeper_registry Keeper account, parsed and checked in the handler.
    pub keeper: UncheckedAccount<'info>,
    #[account(mut)]
    pub publisher: Signer<'info>,
    pub system_program: Program<'info, System>,
}

// ----- Events -----

#[event]
pub struct MarketCreated {
    pub market: Pubkey,
    pub index: u16,
    pub feed: Pubkey,
}

#[event]
pub struct CollateralMoved {
    pub account: Pubkey,
    pub amount: i128,
}

#[event]
pub struct OrderPlaced {
    pub market: Pubkey,
    pub account: Pubkey,
    pub side: u8,
    pub order_type: u8,
    pub price: u64,
    pub size: u64,
    pub filled: u64,
    pub client_id: u64,
    pub index_is_reference: bool,
}

#[event]
pub struct Fill {
    pub market: Pubkey,
    pub maker: Pubkey,
    pub taker: Pubkey,
    pub price: u64,
    pub size: u64,
    pub taker_side: u8,
}

#[event]
pub struct OrderCancelled {
    pub market: Pubkey,
    pub account: Pubkey,
    pub order_id: u64,
}

#[event]
pub struct EventsConsumed {
    pub market: Pubkey,
    pub count: u8,
}

#[event]
pub struct MarkUpdated {
    pub market: Pubkey,
    pub mark: i128,
    pub cum_funding: i128,
}

#[event]
pub struct LiquidationCheck {
    pub account: Pubkey,
    pub confirmations: u8,
    pub required: u8,
    pub healthy: bool,
}

#[event]
pub struct Liquidated {
    pub account: Pubkey,
    pub liquidator: Pubkey,
    pub market: Pubkey,
    pub via_book: u64,
    pub taken_over: u64,
    pub liquidator_fee: i128,
    pub insurance_fee: i128,
    pub insurance_used: i128,
    pub adl_deficit_added: i128,
    pub index_is_reference: bool,
}

#[event]
pub struct Deleveraged {
    pub account: Pubkey,
    pub market: Pubkey,
    pub haircut: i128,
    pub adl_score: i128,
    pub deficit_left: i128,
}

#[event]
pub struct InsuranceFunded {
    pub amount: u64,
    pub insurance: i128,
}

#[event]
pub struct FeesDistributed {
    pub insurance: i128,
    pub protection: u64,
    pub keepers: u64,
}

#[event]
pub struct LiquidationReceipt {
    pub account: Pubkey,
    pub owner: Pubkey,
    pub market: Pubkey,
    pub slot: u64,
    pub unix_ts: i64,
    pub trading_price: i128,
    pub reference_price: i128,
    pub mark_price: i128,
    pub deviation_bps: u32,
    pub equity_at_trading: i128,
    pub maintenance_at_trading: i128,
    pub margin_ratio_trading_bps: u64,
    pub equity_at_reference: i128,
    pub maintenance_at_reference: i128,
    pub margin_ratio_reference_bps: u64,
    pub unhealthy_at_trading: bool,
    pub unhealthy_at_reference: bool,
    /// A held market was diverging, so both feeds had to agree.
    pub dual_feed_required: bool,
    pub confirmations: u8,
    pub required: u8,
}

#[event]
pub struct DesertModeTriggered {
    pub slot: u64,
    pub last_crank_slot: u64,
}

#[event]
pub struct MarketSettledDesert {
    pub market: Pubkey,
    pub price: i128,
    pub from_twap: bool,
}

#[event]
pub struct DesertExited {
    pub account: Pubkey,
    pub pnl: i128,
    pub paid: u64,
    pub insurance_used: i128,
    pub deficit_added: i128,
}

#[event]
pub struct DeficitRepaid {
    pub by: Pubkey,
    pub amount: u64,
    pub deficit_left: i128,
}

#[event]
pub struct SolvencyRootPosted {
    pub root: [u8; 32],
    pub n_accounts: u32,
    pub liabilities: i128,
    pub vault_balance: u64,
    pub snapshot_slot: u64,
    pub seq: u64,
}

#[event]
pub struct MarketBonded {
    pub market: Pubkey,
    pub deployer: Pubkey,
    pub bond: u64,
    pub required: u64,
}

#[event]
pub struct BondChecked {
    pub market: Pubkey,
    pub bond: u64,
    pub required: u64,
    pub short: bool,
}

#[event]
pub struct BondSlashed {
    pub market: Pubkey,
    pub amount: u64,
    pub bond_left: u64,
}

#[error_code]
pub enum PerpError {
    #[msg("Invalid configuration")]
    InvalidConfig,
    #[msg("Amount must be positive")]
    InvalidAmount,
    #[msg("Invalid order")]
    InvalidOrder,
    #[msg("Oracle price is stale")]
    StalePrice,
    #[msg("Order price outside the oracle band")]
    OutsideBand,
    #[msg("Reduce-only")]
    ReduceOnly,
    #[msg("Open interest cap reached")]
    OiCap,
    #[msg("Account notional cap reached")]
    AccountCap,
    #[msg("Insufficient collateral")]
    InsufficientCollateral,
    #[msg("Post-only order would cross")]
    WouldCross,
    #[msg("Order book side is full")]
    BookFull,
    #[msg("Event queue is full; crank consume_events")]
    QueueFull,
    #[msg("Order not found")]
    OrderNotFound,
    #[msg("Too many markets for one margin account")]
    TooManyMarkets,
    #[msg("Market accounts for a held position are missing")]
    MissingMarketAccounts,
    #[msg("Account belongs to another exchange")]
    WrongExchange,
    #[msg("Target has unprocessed fills; crank first")]
    PendingFills,
    #[msg("No position to liquidate")]
    NothingToLiquidate,
    #[msg("Cannot liquidate yourself")]
    SelfLiquidation,
    #[msg("Auto-deleveraging not needed or not applicable")]
    AdlNotNeeded,
    #[msg("Solvency check failed")]
    Insolvent,
    #[msg("Arithmetic overflow")]
    MathOverflow,
    #[msg("The exchange is in Desert Mode")]
    DesertMode,
    #[msg("The exchange is not in Desert Mode")]
    NotDesert,
    #[msg("Keepers are still cranking")]
    KeepersAlive,
    #[msg("Market already settled")]
    AlreadySettled,
    #[msg("Market not settled yet")]
    NotSettled,
    #[msg("Not a staked keeper")]
    NotKeeper,
    #[msg("Signer is not the keeper registry")]
    NotRegistry,
    #[msg("Bond below what the canary odds require")]
    BondTooSmall,
    #[msg("Risk oracle missing, stale or for another market")]
    BadRiskOracle,
    #[msg("Isolated markets cannot share a margin account")]
    Isolated,
    #[msg("Waiting for the protection backstop before ADL")]
    BackstopWindow,
}

#[cfg(test)]
mod layout_tests {
    use super::*;

    #[test]
    /// Offsets the TypeScript readers (client/desert.ts decodeMarket) use.
    #[test]
    fn market_offsets_match_the_client() {
        let mut m = PerpMarket::try_from_slice(&vec![0u8; PerpMarket::INIT_SPACE]).unwrap();
        m.event_queue = Pubkey::new_from_array([7; 32]);
        m.index = 0x0a0b;
        m.mark = 0x1111_2222;
        m.settle_price = 0x3333_4444;
        let mut b = Vec::new();
        m.serialize(&mut b).unwrap();
        let at = |needle: &[u8]| 8 + b.windows(needle.len()).position(|w| w == needle).unwrap();
        assert_eq!(at(&[7; 32]), 136);
        assert_eq!(at(&0x0a0bu16.to_le_bytes()), 168);
        assert_eq!(at(&0x1111_2222i128.to_le_bytes()), 278);
        assert_eq!(at(&0x3333_4444i128.to_le_bytes()), 423);
    }

    fn desert_flag_offset_is_stable() {
        let mut e = Exchange {
            admin: Pubkey::default(),
            collateral_mint: Pubkey::default(),
            vault: Pubkey::default(),
            protection_fee_account: Pubkey::default(),
            keeper_fee_account: Pubkey::default(),
            insurance: 0,
            fee_pool: 0,
            total_collateral: 0,
            adl_deficit: 0,
            n_markets: 0,
            insurance_share_bps: 0,
            protection_share_bps: 0,
            keeper_share_bps: 0,
            bump: 0,
            desert: 1,
            desert_slot: 0,
            desert_ts: 0,
            last_crank_slot: 0,
            desert_after_slots: 0,
            pnl_settled: 0,
            deficit_since_slot: 0,
            base_bond: 0,
            bond_odds_mult_bps: 0,
        };
        let mut data = Vec::new();
        e.try_serialize(&mut data).unwrap();
        assert_eq!(data[DESERT_FLAG_OFFSET], 1);
        e.desert = 0;
        let mut data = Vec::new();
        e.try_serialize(&mut data).unwrap();
        assert_eq!(data[DESERT_FLAG_OFFSET], 0);
        assert_eq!(&data[..8], Exchange::DISCRIMINATOR);
    }
}
