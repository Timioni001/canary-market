//! # oracle_aggregator
//!
//! Ingests two independent prices per market:
//!
//! - the **trading feed**: a Pyth pull-oracle `PriceUpdateV2` account, the
//!   price the perp engine marks and liquidates against;
//! - the **reference feed**: a Switchboard On-Demand pull feed configured as a
//!   median of major exchange prices, used only to settle canaries and to
//!   measure divergence.
//!
//! Every accepted update appends `(slot, ts, trading, reference, deviation)`
//! to an on-chain ring buffer, refreshes the public `FeedHealth`, and raises
//! the running maximum deviation of every open canary window, so canary
//! settlement is a single account read.
//!
//! `update_feeds` is permissionless. A demo mode with an admin-set trading
//! price exists only when the crate is built with the `demo-feed` feature.

use anchor_lang::prelude::*;
use pyth_solana_receiver_sdk::price_update::PriceUpdateV2;

pub mod logic;

declare_id!("4rmAi3ygWHetQCfg9Rqds3V4Pq8rKCRJ4zHRKKtmp6of");

pub const RING_LEN: usize = 128;
pub const MAX_WINDOWS: usize = 24;
/// A window whose largest gap between observations exceeds this is settled Void.
pub const DEFAULT_MAX_GAP_SECS: i64 = 120;

#[program]
pub mod oracle_aggregator {
    use super::*;

    pub fn init_market_feed(ctx: Context<InitMarketFeed>, args: InitArgs) -> Result<()> {
        require!(args.max_age_secs > 0 && args.max_age_secs <= 300, AggError::InvalidConfig);
        require!(args.max_conf_bps > 0 && args.alert_bps > 0, AggError::InvalidConfig);
        require!(args.max_ref_staleness_slots > 0, AggError::InvalidConfig);
        let mut f = ctx.accounts.market_feed.load_init()?;
        f.admin = ctx.accounts.admin.key();
        f.market_id = args.market_id;
        f.pyth_feed_id = args.pyth_feed_id;
        f.switchboard_feed = args.switchboard_feed;
        f.max_age_secs = args.max_age_secs;
        f.max_ref_staleness_slots = args.max_ref_staleness_slots;
        f.max_conf_bps = args.max_conf_bps;
        f.alert_bps = args.alert_bps;
        f.max_gap_secs = DEFAULT_MAX_GAP_SECS;
        f.bump = ctx.bumps.market_feed;
        Ok(())
    }

    /// Permissionless: read both oracles, validate, record.
    pub fn update_feeds(ctx: Context<UpdateFeeds>) -> Result<()> {
        let clock = Clock::get()?;
        let mut f = ctx.accounts.market_feed.load_mut()?;

        // Trading feed (Pyth). The SDK enforces the feed id and max age.
        let p = ctx
            .accounts
            .price_update
            .get_price_no_older_than(&clock, f.max_age_secs as u64, &f.pyth_feed_id)
            .map_err(|_| error!(AggError::StaleTradingPrice))?;
        let trading = logic::normalize(p.price as i128, p.exponent).map_err(|_| error!(AggError::MathOverflow))?;
        let conf = logic::normalize(p.conf as i128, p.exponent).map_err(|_| error!(AggError::MathOverflow))?;
        let conf_bps = logic::conf_bps(trading, conf.max(0) as u64).map_err(|_| error!(AggError::InvalidPrice))?;
        let age = clock.unix_timestamp - p.publish_time;

        #[cfg(feature = "demo-feed")]
        let trading = if f.demo_mode == 1 { f.demo_price } else { trading };

        if let Err(r) = logic::check_trading(trading, conf_bps, age, f.max_age_secs, f.max_conf_bps) {
            emit!(PriceRejected { market_id: f.market_id, slot: clock.slot, reason: r as u8 });
            return match r {
                logic::Reject::Stale => err!(AggError::StaleTradingPrice),
                logic::Reject::ConfidenceTooWide => err!(AggError::ConfidenceTooWide),
                logic::Reject::NonPositive => err!(AggError::InvalidPrice),
            };
        }

        // Reference feed (Switchboard On-Demand pull feed).
        let sb = &ctx.accounts.switchboard_feed;
        require_keys_eq!(sb.key(), f.switchboard_feed, AggError::WrongReferenceFeed);
        let sb_owner = sb.owner.to_bytes();
        require!(
            sb_owner == switchboard_on_demand::ON_DEMAND_DEVNET_PID.to_bytes()
                || sb_owner == switchboard_on_demand::ON_DEMAND_MAINNET_PID.to_bytes(),
            AggError::WrongReferenceFeed
        );
        let reference = {
            let data = sb.try_borrow_data()?;
            let feed = switchboard_on_demand::PullFeedAccountData::parse(data).map_err(|_| error!(AggError::WrongReferenceFeed))?;
            // The feed's own staleness rule, then the market's (usually stricter) one.
            let v = feed.value(clock.slot).map_err(|_| error!(AggError::StaleReferencePrice))?;
            let result_slot = feed.result.result_slot().unwrap_or(0);
            require!(
                clock.slot.saturating_sub(result_slot) <= f.max_ref_staleness_slots,
                AggError::StaleReferencePrice
            );
            logic::normalize(v.mantissa(), -(v.scale() as i32)).map_err(|_| error!(AggError::MathOverflow))?
        };
        require!(reference > 0, AggError::InvalidPrice);

        let dev = logic::deviation_bps(trading, reference).map_err(|_| error!(AggError::InvalidPrice))?;
        f.record(clock.slot, clock.unix_timestamp, trading, reference, dev, conf_bps);
        emit!(FeedUpdated {
            market_id: f.market_id,
            slot: clock.slot,
            trading,
            reference,
            deviation_bps: dev,
            conf_bps,
            divergence_streak: f.health.divergence_streak,
        });
        Ok(())
    }

    /// Open a canary window `[start, end)`. Permissionless (the canary
    /// program calls it when it rolls a window); bounded by `MAX_WINDOWS`.
    pub fn open_window(ctx: Context<MutFeed>, start: i64, end: i64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(end > start && start >= now - 60 && end - start <= 7 * 86_400, AggError::InvalidWindow);
        let mut f = ctx.accounts.market_feed.load_mut()?;
        if f.find_window(start, end).is_some() {
            return Ok(());
        }
        let slot = f.free_window_slot(now).ok_or(error!(AggError::NoFreeWindow))?;
        f.windows[slot] = Window { start, end, max_dev_bps: 0, max_gap_secs: 0, last_obs_ts: start, active: 1, _pad: [0; 7] };
        emit!(WindowOpened { market_id: f.market_id, index: slot as u8, start, end });
        Ok(())
    }

    #[cfg(feature = "demo-feed")]
    pub fn set_demo_price(ctx: Context<AdminFeed>, enabled: bool, price: i64) -> Result<()> {
        require!(price > 0 || !enabled, AggError::InvalidPrice);
        let mut f = ctx.accounts.market_feed.load_mut()?;
        f.demo_mode = enabled as u8;
        f.demo_price = price;
        emit!(DemoPriceSet { market_id: f.market_id, enabled, price });
        Ok(())
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitArgs {
    pub market_id: [u8; 16],
    pub pyth_feed_id: [u8; 32],
    pub switchboard_feed: Pubkey,
    pub max_age_secs: i64,
    pub max_ref_staleness_slots: u64,
    pub max_conf_bps: u32,
    pub alert_bps: u32,
}

#[derive(Accounts)]
#[instruction(args: InitArgs)]
pub struct InitMarketFeed<'info> {
    #[account(init, payer = admin, space = 8 + core::mem::size_of::<MarketFeed>(), seeds = [b"feed", args.market_id.as_ref()], bump)]
    pub market_feed: AccountLoader<'info, MarketFeed>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateFeeds<'info> {
    #[account(mut)]
    pub market_feed: AccountLoader<'info, MarketFeed>,
    pub price_update: Account<'info, PriceUpdateV2>,
    /// CHECK: owner and key are verified against the market's configured
    /// Switchboard On-Demand feed before the data is parsed.
    pub switchboard_feed: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct MutFeed<'info> {
    #[account(mut)]
    pub market_feed: AccountLoader<'info, MarketFeed>,
}

#[derive(Accounts)]
pub struct AdminFeed<'info> {
    #[account(mut, has_one = admin)]
    pub market_feed: AccountLoader<'info, MarketFeed>,
    pub admin: Signer<'info>,
}

#[zero_copy]
#[derive(Default, Debug)]
pub struct Observation {
    pub slot: u64,
    pub ts: i64,
    pub trading: i64,
    pub reference: i64,
    pub deviation_bps: u32,
    pub conf_bps: u32,
}

/// Public health of the trading feed, read by the risk controller.
#[zero_copy]
#[derive(Default, Debug)]
pub struct FeedHealth {
    pub last_slot: u64,
    pub last_ts: i64,
    pub trading: i64,
    pub reference: i64,
    pub deviation_bps: u32,
    pub conf_bps: u32,
    pub divergence_streak: u16,
    pub _pad: [u8; 6],
    pub updates: u64,
}

#[zero_copy]
#[derive(Default, Debug)]
pub struct Window {
    pub start: i64,
    pub end: i64,
    pub last_obs_ts: i64,
    pub max_dev_bps: u32,
    pub max_gap_secs: u32,
    pub active: u8,
    pub _pad: [u8; 7],
}

#[account(zero_copy)]
pub struct MarketFeed {
    pub admin: Pubkey,
    pub switchboard_feed: Pubkey,
    pub pyth_feed_id: [u8; 32],
    pub market_id: [u8; 16],
    pub max_age_secs: i64,
    pub max_ref_staleness_slots: u64,
    pub max_gap_secs: i64,
    pub demo_price: i64,
    pub max_conf_bps: u32,
    pub alert_bps: u32,
    pub head: u32,
    pub count: u32,
    pub demo_mode: u8,
    pub bump: u8,
    pub _pad: [u8; 6],
    pub health: FeedHealth,
    pub ring: [Observation; RING_LEN],
    pub windows: [Window; MAX_WINDOWS],
}

impl MarketFeed {
    pub fn record(&mut self, slot: u64, ts: i64, trading: i64, reference: i64, dev: u32, conf_bps: u32) {
        let i = self.head as usize % RING_LEN;
        self.ring[i] = Observation { slot, ts, trading, reference, deviation_bps: dev, conf_bps };
        self.head = ((i + 1) % RING_LEN) as u32;
        self.count = (self.count + 1).min(RING_LEN as u32);
        let streak = logic::next_streak(self.health.divergence_streak, dev, self.alert_bps);
        self.health = FeedHealth {
            last_slot: slot,
            last_ts: ts,
            trading,
            reference,
            deviation_bps: dev,
            conf_bps,
            divergence_streak: streak,
            _pad: [0; 6],
            updates: self.health.updates.saturating_add(1),
        };
        for w in self.windows.iter_mut().filter(|w| w.active == 1) {
            if ts >= w.start && ts < w.end {
                w.max_dev_bps = logic::update_window_max(w.start, w.end, ts, w.max_dev_bps, dev);
                let gap = (ts - w.last_obs_ts).max(0) as u32;
                w.max_gap_secs = w.max_gap_secs.max(gap);
                w.last_obs_ts = ts;
            } else if ts >= w.end && w.last_obs_ts < w.end {
                // First observation after the window: close out the final gap.
                let gap = (w.end - w.last_obs_ts).max(0) as u32;
                w.max_gap_secs = w.max_gap_secs.max(gap);
                w.last_obs_ts = w.end;
            }
        }
    }

    pub fn find_window(&self, start: i64, end: i64) -> Option<usize> {
        self.windows.iter().position(|w| w.active == 1 && w.start == start && w.end == end)
    }

    /// A slot is free if never used or if its window ended more than a day
    /// ago (canaries must settle within that grace period).
    fn free_window_slot(&self, now: i64) -> Option<usize> {
        self.windows.iter().position(|w| w.active == 0 || w.end + 86_400 < now)
    }

    /// Settlement view of a window: `Some((max_dev_bps, complete, max_gap))`
    /// once an observation at or after `end` has been recorded.
    pub fn window_result(&self, index: usize, start: i64, end: i64) -> Option<(u32, bool, u32)> {
        let w = self.windows.get(index)?;
        if w.active != 1 || w.start != start || w.end != end {
            return None;
        }
        let finalized = self.health.last_ts >= end && w.last_obs_ts >= end;
        Some((w.max_dev_bps, finalized, w.max_gap_secs))
    }
}

#[event]
pub struct FeedUpdated {
    pub market_id: [u8; 16],
    pub slot: u64,
    pub trading: i64,
    pub reference: i64,
    pub deviation_bps: u32,
    pub conf_bps: u32,
    pub divergence_streak: u16,
}

#[event]
pub struct PriceRejected {
    pub market_id: [u8; 16],
    pub slot: u64,
    pub reason: u8,
}

#[event]
pub struct WindowOpened {
    pub market_id: [u8; 16],
    pub index: u8,
    pub start: i64,
    pub end: i64,
}

#[event]
pub struct DemoPriceSet {
    pub market_id: [u8; 16],
    pub enabled: bool,
    pub price: i64,
}

#[error_code]
pub enum AggError {
    #[msg("Invalid configuration")]
    InvalidConfig,
    #[msg("Trading price is stale")]
    StaleTradingPrice,
    #[msg("Reference price is stale")]
    StaleReferencePrice,
    #[msg("Trading price confidence interval too wide")]
    ConfidenceTooWide,
    #[msg("Price must be positive")]
    InvalidPrice,
    #[msg("Reference feed account does not match the market")]
    WrongReferenceFeed,
    #[msg("Invalid canary window")]
    InvalidWindow,
    #[msg("No free window slot")]
    NoFreeWindow,
    #[msg("Arithmetic overflow")]
    MathOverflow,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed() -> MarketFeed {
        let mut f: MarketFeed = bytemuck_zeroed();
        f.alert_bps = 200;
        f.windows[0] = Window { start: 100, end: 200, last_obs_ts: 100, max_dev_bps: 0, max_gap_secs: 0, active: 1, _pad: [0; 7] };
        f
    }

    fn bytemuck_zeroed() -> MarketFeed {
        // Zero-copy accounts are plain old data: all-zero is a valid value.
        anchor_lang::__private::bytemuck::Zeroable::zeroed()
    }

    #[test]
    fn ring_and_windows() {
        let mut f = feed();
        for k in 0..300u64 {
            let ts = 90 + k as i64;
            let dev = if ts == 150 { 750 } else { 20 };
            f.record(k, ts, 100, 100, dev, 5);
        }
        assert_eq!(f.count as usize, RING_LEN);
        assert_eq!(f.health.updates, 300);
        let (max, done, gap) = f.window_result(0, 100, 200).unwrap();
        assert_eq!(max, 750);
        assert!(done);
        assert!(gap <= 1);
        assert!(f.window_result(0, 100, 201).is_none(), "window identity checked");
    }

    #[test]
    fn gaps_are_tracked() {
        let mut f = feed();
        f.record(1, 110, 100, 100, 10, 5);
        f.record(2, 190, 100, 100, 10, 5);
        f.record(3, 260, 100, 100, 10, 5);
        let (_, done, gap) = f.window_result(0, 100, 200).unwrap();
        assert!(done);
        assert_eq!(gap, 80);
    }

    #[test]
    fn streak_resets() {
        let mut f = feed();
        f.record(1, 120, 103, 100, 300, 5);
        f.record(2, 121, 103, 100, 300, 5);
        assert_eq!(f.health.divergence_streak, 2);
        f.record(3, 122, 100, 100, 0, 5);
        assert_eq!(f.health.divergence_streak, 0);
    }
}

#[cfg(test)]
mod layout {
    #[test]
    fn account_size() {
        // Created by Anchor `init` (under the 10 KiB CPI limit).
        let size = 8 + core::mem::size_of::<super::MarketFeed>();
        assert!(size <= 10_240, "{size}");
        println!("MarketFeed account size: {size}");
    }
}
