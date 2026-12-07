//! # oracle_aggregator
//!
//! Ingests two independent prices per market:
//!
//! - the **trading feed**: a Pyth pull-oracle `PriceUpdateV2` account, the
//!   price the perp engine marks and liquidates against;
//! - the **reference price**: the stake-weighted median of independent
//!   sources, used only to settle canaries and to measure divergence. The
//!   sources are a Switchboard On-Demand pull feed (weighted by `sb_weight`)
//!   and up to `MAX_PUBLISHERS` staked publishers registered through the
//!   keeper registry, each weighted by its stake. A source counts only while
//!   fresh, and at least `min_sources` must be fresh. Pyth is the price being
//!   watched, so it is never a reference source.
//!
//! A publisher whose price sits more than `slash_dev_bps` from the median for
//! `strike_limit` updates in a row can be slashed by the keeper registry,
//! which then ejects it from the set.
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

declare_id!("ASeYF3d13EnNW9witTBxpsrrioLcywQ4HGPS1sVqviyk");

pub const RING_LEN: usize = 128;
pub const MAX_WINDOWS: usize = 24;
/// How long a window's record is kept after it ends before its slot can be
/// reused. The keeper settles pools within minutes; a pool whose record is
/// gone settles through optimistic resolution, which starts an hour after
/// the end. Two hours keeps 15 minute, 1 hour and 4 hour canaries rolling
/// on 24 slots.
pub const WINDOW_RETAIN_SECS: i64 = 2 * 3_600;
/// A window whose largest gap between observations exceeds this is settled Void.
pub const DEFAULT_MAX_GAP_SECS: i64 = 120;
pub const MAX_PUBLISHERS: usize = 8;

/// The keeper registry program. Publishers stake there; only its registry PDA
/// may eject a publisher (after slashing it).
pub const KEEPER_REGISTRY_ID: Pubkey = pubkey!("5TxNXmTgDPfpR4yWRW1VTHnfm3Xkae3C3q5nRb6TRYRy");
/// Anchor discriminator of `keeper_registry::Keeper`. Checked against the
/// registry crate in its tests (this crate cannot depend on it).
pub const KEEPER_DISCRIMINATOR: [u8; 8] = [127, 221, 194, 46, 120, 73, 144, 77];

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
        apply_reference_config(&mut f, &args.reference)?;
        Ok(())
    }

    /// Admin: tune the reference sources.
    pub fn set_reference_config(ctx: Context<AdminConfig>, cfg: ReferenceConfig) -> Result<()> {
        let mut f = ctx.accounts.market_feed.load_mut()?;
        apply_reference_config(&mut f, &cfg)
    }

    /// Join the publisher set. The signer must own a keeper registry stake of
    /// at least `min_publisher_stake` that is not unstaking.
    pub fn register_publisher(ctx: Context<PublisherCtx>) -> Result<()> {
        let k = read_keeper(&ctx.accounts.keeper)?;
        require_keys_eq!(k.owner, ctx.accounts.authority.key(), AggError::NotPublisher);
        let mut f = ctx.accounts.market_feed.load_mut()?;
        require!(k.stake >= f.min_publisher_stake && k.stake > 0 && k.unstake_at == 0, AggError::StakeTooLow);
        let me = ctx.accounts.authority.key();
        require!(!f.publishers.iter().any(|p| p.active == 1 && p.authority == me), AggError::AlreadyPublisher);
        let i = f.publishers.iter().position(|p| p.active == 0).ok_or(error!(AggError::PublisherSetFull))?;
        f.publishers[i] = Publisher { authority: me, keeper: ctx.accounts.keeper.key(), stake: k.stake, price: 0, ts: 0, strikes: 0, active: 1, _pad: [0; 5] };
        emit!(PublisherChanged { market_id: f.market_id, index: i as u8, authority: me, active: true, stake: k.stake });
        Ok(())
    }

    /// A publisher posts its price (9 decimals), typically the median of major
    /// exchanges. Its weight is refreshed from its current stake.
    pub fn submit_price(ctx: Context<PublisherCtx>, price: i64) -> Result<()> {
        require!(price > 0, AggError::InvalidPrice);
        let k = read_keeper(&ctx.accounts.keeper)?;
        let me = ctx.accounts.authority.key();
        require_keys_eq!(k.owner, me, AggError::NotPublisher);
        let now = Clock::get()?.unix_timestamp;
        let mut f = ctx.accounts.market_feed.load_mut()?;
        let p = f.publishers.iter_mut().find(|p| p.active == 1 && p.authority == me).ok_or(error!(AggError::NotPublisher))?;
        require_keys_eq!(p.keeper, ctx.accounts.keeper.key(), AggError::NotPublisher);
        // An unstaking publisher keeps its seat but carries no weight.
        p.stake = if k.unstake_at == 0 { k.stake } else { 0 };
        p.price = price;
        p.ts = now;
        Ok(())
    }

    /// Only the keeper registry (signing with its registry PDA) may eject a
    /// publisher, and only one with `strike_limit` strikes: it slashes first.
    pub fn eject_publisher(ctx: Context<EjectPublisher>, index: u8) -> Result<()> {
        let (registry, _) = Pubkey::find_program_address(&[b"registry"], &KEEPER_REGISTRY_ID);
        require_keys_eq!(ctx.accounts.registry.key(), registry, AggError::NotRegistry);
        let mut f = ctx.accounts.market_feed.load_mut()?;
        let limit = f.strike_limit;
        let p = f.publishers.get_mut(index as usize).ok_or(error!(AggError::NotPublisher))?;
        require!(p.active == 1 && p.strikes >= limit, AggError::NotSlashable);
        p.active = 0;
        let authority = p.authority;
        let market_id = f.market_id;
        emit!(PublisherChanged { market_id, index, authority, active: false, stake: 0 });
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

        // Reference: stake-weighted median of the fresh independent sources.
        let sb_price = if f.switchboard_feed != Pubkey::default() && f.sb_weight > 0 {
            switchboard_price(&ctx.accounts.switchboard_feed, f.switchboard_feed, clock.slot, f.max_ref_staleness_slots)?
        } else {
            None
        };
        let (reference, n) = f.reference(sb_price, clock.unix_timestamp).ok_or(error!(AggError::StaleReferencePrice))?;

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
        emit!(ReferenceComputed { market_id: f.market_id, slot: clock.slot, reference, sources: n as u8, switchboard: sb_price.is_some() });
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
    pub reference: ReferenceConfig,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct ReferenceConfig {
    /// Weight of the Switchboard feed in the median, in stake units. 0 leaves it out.
    pub sb_weight: u64,
    /// Fresh sources needed for a reference price.
    pub min_sources: u8,
    /// A publisher price older than this is not used.
    pub max_pub_age_secs: i64,
    /// Stake needed to join the publisher set.
    pub min_publisher_stake: u64,
    /// A publisher further than this from the median earns a strike.
    pub slash_dev_bps: u32,
    /// Consecutive strikes that make a publisher slashable.
    pub strike_limit: u16,
}

fn apply_reference_config(f: &mut MarketFeed, c: &ReferenceConfig) -> Result<()> {
    require!(c.min_sources >= 1 && c.max_pub_age_secs > 0 && c.max_pub_age_secs <= 300, AggError::InvalidConfig);
    require!(c.slash_dev_bps > 0 && c.strike_limit > 0 && c.min_publisher_stake > 0, AggError::InvalidConfig);
    f.sb_weight = c.sb_weight;
    f.min_sources = c.min_sources;
    f.max_pub_age_secs = c.max_pub_age_secs;
    f.min_publisher_stake = c.min_publisher_stake;
    f.slash_dev_bps = c.slash_dev_bps;
    f.strike_limit = c.strike_limit;
    Ok(())
}

/// The Switchboard price if the configured feed is present, valid and fresh.
/// A missing or stale feed is not an error: it simply is not a source.
fn switchboard_price(sb: &UncheckedAccount, expected: Pubkey, slot: u64, max_staleness: u64) -> Result<Option<i64>> {
    require_keys_eq!(sb.key(), expected, AggError::WrongReferenceFeed);
    let owner = sb.owner.to_bytes();
    if owner != switchboard_on_demand::ON_DEMAND_DEVNET_PID.to_bytes() && owner != switchboard_on_demand::ON_DEMAND_MAINNET_PID.to_bytes() {
        return Ok(None);
    }
    let data = sb.try_borrow_data()?;
    let Ok(feed) = switchboard_on_demand::PullFeedAccountData::parse(data) else { return Ok(None) };
    // The feed's own staleness rule, then the market's (usually stricter) one.
    let Ok(v) = feed.value(slot) else { return Ok(None) };
    if slot.saturating_sub(feed.result.result_slot().unwrap_or(0)) > max_staleness {
        return Ok(None);
    }
    let px = logic::normalize(v.mantissa(), -(v.scale() as i32)).map_err(|_| error!(AggError::MathOverflow))?;
    Ok((px > 0).then_some(px))
}

#[derive(Debug, PartialEq, Eq)]
pub struct KeeperStake {
    pub owner: Pubkey,
    pub stake: u64,
    pub unstake_at: i64,
}

/// Parses a `keeper_registry::Keeper` account owned by `owner`: its owner
/// wallet, stake and unstake time. Tested against the real layout in the
/// keeper registry crate.
pub fn parse_keeper(owner: &Pubkey, d: &[u8]) -> Option<KeeperStake> {
    // discriminator 8 | owner 32 | registry 32 | stake 8 | owed 8 | slashed 8 | unstake_at 8
    if *owner != KEEPER_REGISTRY_ID || d.len() < 104 || d[..8] != KEEPER_DISCRIMINATOR {
        return None;
    }
    let u64_at = |o: usize| u64::from_le_bytes(d[o..o + 8].try_into().unwrap());
    Some(KeeperStake { owner: Pubkey::new_from_array(d[8..40].try_into().unwrap()), stake: u64_at(72), unstake_at: u64_at(96) as i64 })
}

fn read_keeper(a: &UncheckedAccount) -> Result<KeeperStake> {
    parse_keeper(a.owner, &a.try_borrow_data()?).ok_or(error!(AggError::NotPublisher))
}

#[derive(Accounts)]
pub struct PublisherCtx<'info> {
    #[account(mut)]
    pub market_feed: AccountLoader<'info, MarketFeed>,
    /// CHECK: owner, discriminator and owner field are verified in read_keeper.
    pub keeper: UncheckedAccount<'info>,
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
pub struct EjectPublisher<'info> {
    #[account(mut)]
    pub market_feed: AccountLoader<'info, MarketFeed>,
    /// The keeper registry's registry PDA, signing through CPI.
    pub registry: Signer<'info>,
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
pub struct AdminConfig<'info> {
    #[account(mut, has_one = admin)]
    pub market_feed: AccountLoader<'info, MarketFeed>,
    pub admin: Signer<'info>,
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
    /// Fresh reference sources behind the last reference price.
    pub sources: u8,
    /// 1 if Switchboard was one of them.
    pub sb_used: u8,
    pub _pad: [u8; 4],
    pub updates: u64,
}

/// A staked reference publisher.
#[zero_copy]
#[derive(Default, Debug)]
pub struct Publisher {
    pub authority: Pubkey,
    /// Its keeper registry account.
    pub keeper: Pubkey,
    /// Weight: stake at the last submission.
    pub stake: u64,
    pub price: i64,
    pub ts: i64,
    pub strikes: u16,
    pub active: u8,
    pub _pad: [u8; 5],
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
    pub sb_weight: u64,
    pub min_publisher_stake: u64,
    pub max_pub_age_secs: i64,
    pub slash_dev_bps: u32,
    pub strike_limit: u16,
    pub min_sources: u8,
    pub _pad2: [u8; 1],
    pub publishers: [Publisher; MAX_PUBLISHERS],
}

impl MarketFeed {
    fn publisher_fresh(&self, p: &Publisher, now: i64) -> bool {
        p.active == 1 && p.stake > 0 && p.price > 0 && now - p.ts <= self.max_pub_age_secs && now >= p.ts
    }

    /// The stake-weighted median of the fresh sources and how many there
    /// were, or None below `min_sources`. Updates publisher strikes and the
    /// health's source counts.
    pub fn reference(&mut self, sb_price: Option<i64>, now: i64) -> Option<(i64, usize)> {
        let mut src = [(0i64, 0u64); MAX_PUBLISHERS + 1];
        let mut n = 0;
        if let Some(px) = sb_price {
            src[n] = (px, self.sb_weight);
            n += 1;
        }
        for p in self.publishers.iter().filter(|p| self.publisher_fresh(p, now)) {
            src[n] = (p.price, p.stake);
            n += 1;
        }
        if n < self.min_sources.max(1) as usize {
            return None;
        }
        let reference = logic::weighted_median(&mut src[..n]).filter(|r| *r > 0)?;
        let bound = self.slash_dev_bps;
        for i in 0..MAX_PUBLISHERS {
            if self.publisher_fresh(&self.publishers[i], now) {
                let p = &mut self.publishers[i];
                p.strikes = logic::next_strikes(p.strikes, p.price, reference, bound);
            }
        }
        self.health.sources = n as u8;
        self.health.sb_used = sb_price.is_some() as u8;
        Some((reference, n))
    }

    pub fn record(&mut self, slot: u64, ts: i64, trading: i64, reference: i64, dev: u32, conf_bps: u32) {
        let i = self.head as usize % RING_LEN;
        self.ring[i] = Observation { slot, ts, trading, reference, deviation_bps: dev, conf_bps };
        self.head = ((i + 1) % RING_LEN) as u32;
        self.count = (self.count + 1).min(RING_LEN as u32);
        let streak = logic::next_streak(self.health.divergence_streak, dev, self.alert_bps);
        let (sources, sb_used) = (self.health.sources, self.health.sb_used);
        self.health = FeedHealth {
            last_slot: slot,
            last_ts: ts,
            trading,
            reference,
            deviation_bps: dev,
            conf_bps,
            divergence_streak: streak,
            sources,
            sb_used,
            _pad: [0; 4],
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

    /// Time-weighted average of the independent reference over the last
    /// `window_secs` up to `end`, from the observation ring.
    pub fn reference_twap(&self, end: i64, window_secs: i64) -> Option<i64> {
        let n = self.count as usize;
        let mut obs = [(0i64, 0i64); RING_LEN];
        for (k, o) in obs.iter_mut().enumerate().take(n) {
            let r = &self.ring[(self.head as usize + RING_LEN - n + k) % RING_LEN];
            *o = (r.ts, r.reference);
        }
        logic::twap(&obs[..n], end - window_secs, end)
    }

    pub fn find_window(&self, start: i64, end: i64) -> Option<usize> {
        self.windows.iter().position(|w| w.active == 1 && w.start == start && w.end == end)
    }

    /// A slot is free if never used or if its window ended more than a day
    /// ago (canaries must settle within that grace period).
    fn free_window_slot(&self, now: i64) -> Option<usize> {
        self.windows.iter().position(|w| w.active == 0 || w.end + WINDOW_RETAIN_SECS < now)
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
pub struct ReferenceComputed {
    pub market_id: [u8; 16],
    pub slot: u64,
    pub reference: i64,
    pub sources: u8,
    pub switchboard: bool,
}

#[event]
pub struct PublisherChanged {
    pub market_id: [u8; 16],
    pub index: u8,
    pub authority: Pubkey,
    pub active: bool,
    pub stake: u64,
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
    #[msg("Not a registered publisher for this market")]
    NotPublisher,
    #[msg("Publisher stake below the minimum")]
    StakeTooLow,
    #[msg("Already a publisher")]
    AlreadyPublisher,
    #[msg("Publisher set is full")]
    PublisherSetFull,
    #[msg("Only the keeper registry may eject a publisher")]
    NotRegistry,
    #[msg("Publisher has not reached the strike limit")]
    NotSlashable,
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
    fn window_slots_free_after_retention() {
        let mut f = feed();
        for (k, w) in f.windows.iter_mut().enumerate() {
            *w = Window { start: k as i64, end: 1_000, max_dev_bps: 0, max_gap_secs: 0, last_obs_ts: 0, active: 1, _pad: [0; 7] };
        }
        assert_eq!(f.free_window_slot(1_000 + WINDOW_RETAIN_SECS), None, "kept until the retention passes");
        assert_eq!(f.free_window_slot(1_001 + WINDOW_RETAIN_SECS), Some(0));
        // A reused slot never settles the old pool: identity is checked.
        f.windows[0] = Window { start: 9_000, end: 9_900, max_dev_bps: 0, max_gap_secs: 0, last_obs_ts: 9_000, active: 1, _pad: [0; 7] };
        assert!(f.window_result(0, 0, 1_000).is_none());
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

    fn publisher(price: i64, stake: u64, ts: i64) -> Publisher {
        Publisher { authority: Pubkey::new_unique(), keeper: Pubkey::new_unique(), stake, price, ts, strikes: 0, active: 1, _pad: [0; 5] }
    }

    fn with_sources(f: &mut MarketFeed) {
        f.sb_weight = 10;
        f.min_sources = 2;
        f.max_pub_age_secs = 30;
        f.slash_dev_bps = 100;
        f.strike_limit = 3;
    }

    #[test]
    fn reference_is_the_stake_weighted_median_of_fresh_sources() {
        let mut f = feed();
        with_sources(&mut f);
        f.publishers[0] = publisher(100_000, 20, 1_000);
        f.publishers[1] = publisher(101_000, 5, 1_000);
        f.publishers[2] = publisher(150_000, 5, 900); // stale: ignored
        // Switchboard down: two fresh publishers are enough.
        assert_eq!(f.reference(None, 1_010), Some((100_000, 2)));
        assert_eq!((f.health.sources, f.health.sb_used), (2, 0));
        // With Switchboard: three sources.
        assert_eq!(f.reference(Some(100_500), 1_010).map(|r| r.1), Some(3));
        assert_eq!(f.health.sb_used, 1);
        // Too few fresh sources: no reference.
        assert_eq!(f.reference(None, 1_040), None);
    }

    #[test]
    fn a_publisher_far_from_the_median_collects_strikes() {
        let mut f = feed();
        with_sources(&mut f);
        f.publishers[0] = publisher(100_000, 50, 1_000);
        f.publishers[1] = publisher(100_100, 50, 1_000);
        f.publishers[2] = publisher(130_000, 10, 1_000);
        for _ in 0..3 {
            f.reference(Some(100_050), 1_001).unwrap();
        }
        assert_eq!(f.publishers[2].strikes, 3, "liar reaches the strike limit");
        assert_eq!(f.publishers[0].strikes, 0);
        // Back in line: strikes reset.
        f.publishers[2].price = 100_000;
        f.reference(Some(100_050), 1_001).unwrap();
        assert_eq!(f.publishers[2].strikes, 0);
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

    /// Offsets the TypeScript decoder (client/decode.ts FEED) reads.
    #[test]
    fn offsets_match_the_client() {
        use core::mem::offset_of;
        use super::{FeedHealth, MarketFeed, Publisher};
        assert_eq!(8 + core::mem::size_of::<MarketFeed>(), 7112);
        assert_eq!(offset_of!(MarketFeed, health), 168);
        assert_eq!(offset_of!(MarketFeed, ring), 224);
        assert_eq!(offset_of!(MarketFeed, windows), 5344);
        assert_eq!(offset_of!(MarketFeed, sb_weight), 6304);
        assert_eq!(offset_of!(MarketFeed, min_sources), 6334);
        assert_eq!(offset_of!(MarketFeed, publishers), 6336);
        assert_eq!(core::mem::size_of::<Publisher>(), 96);
        assert_eq!(offset_of!(Publisher, strikes), 88);
        assert_eq!(offset_of!(Publisher, active), 90);
        assert_eq!(offset_of!(FeedHealth, sources), 42);
        assert_eq!(offset_of!(FeedHealth, sb_used), 43);
    }
}
