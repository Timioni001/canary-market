//! # risk_controller
//!
//! Turns canary odds and oracle health into live perp limits.
//!
//! `update_risk` is permissionless. It reads the aggregator's `FeedHealth`
//! and the registered canary pools (one per threshold x horizon cell), builds
//! the probability surface, computes the feed risk score (liquidity-weighted,
//! on the monotone projection, blended with live deviation, confidence and
//! streak signals; a stale feed forces the score to 1), and steps the
//! smoothed, hysteretic, rate-capped controller. The resulting limits are
//! stored in the public `RiskMarket` account, which the perp engine reads,
//! and every change is emitted as an event with old, new and target values.
//!
//! Each update also refreshes the market's **risk oracle** account
//! (`[b"risk_oracle", risk_market]`): a stable, versioned, read-only layout of
//! the Canary Score, risk state, canary odds and live limits that any Solana
//! program can read with the `canary-risk-oracle` crate.

use anchor_lang::prelude::*;
use canary::Pool;
use canary_math::controller::{ControllerParams, ControllerState, RiskState};
use canary_math::surface::{feed_risk_score, ScoreParams, Surface, MAX_DIM};
use canary_math::{Fp, MathError};
use oracle_aggregator::MarketFeed;

pub mod logic;
use logic::RawLimits;

declare_id!("5XPoBeJK3udoBLkHGYPGLkV6bZMVxXeG1HU1MNY98M26");

#[program]
pub mod risk_controller {
    use super::*;

    pub fn init_risk_market(ctx: Context<InitRiskMarket>, args: InitRiskArgs) -> Result<()> {
        let surface = Surface::new(&args.thresholds_bps, &args.horizons_secs).map_err(math_err)?;
        require!(args.oi_cap > 0 && args.account_cap > 0 && args.account_cap <= args.oi_cap, RiskError::InvalidConfig);
        let r = &mut ctx.accounts.risk_market;
        r.admin = ctx.accounts.admin.key();
        r.feed = ctx.accounts.feed.key();
        r.n_thresholds = surface.n_thresholds;
        r.n_horizons = surface.n_horizons;
        r.thresholds_bps = surface.thresholds_bps;
        r.horizons_secs = surface.horizons_secs;
        r.pools = [[Pubkey::default(); MAX_DIM]; MAX_DIM];
        r.oi_cap = args.oi_cap;
        r.account_cap = args.account_cap;
        r.bump = ctx.bumps.risk_market;
        let st = ControllerState::new(&r.params()).map_err(math_err)?;
        r.save(&st);
        Ok(())
    }

    /// Permissionless. Point a surface cell at a canary pool. The pool must
    /// be on this market's feed with the cell's threshold and horizon, and
    /// must be tradable. An occupied cell can only be replaced once its pool
    /// is no longer informative (frozen or settled), and only by a pool
    /// expiring later, so nobody can swap a deep pool for a thin one.
    pub fn register_pool(ctx: Context<RegisterPool>, i: u8, j: u8) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let r = &mut ctx.accounts.risk_market;
        let p = &ctx.accounts.pool;
        let (i, j) = (i as usize, j as usize);
        require!(i < r.n_thresholds as usize && j < r.n_horizons as usize, RiskError::BadCell);
        require_keys_eq!(p.feed, r.feed, RiskError::PoolMismatch);
        require!(p.threshold_bps == r.thresholds_bps[i], RiskError::PoolMismatch);
        require!(p.window_end - p.window_start == r.horizons_secs[j] as i64, RiskError::PoolMismatch);
        require!(logic::pool_cell(p, now).map_err(math_err)?.is_some(), RiskError::PoolNotTradable);

        let current = r.pools[i][j];
        if current != Pubkey::default() {
            let cur = ctx.accounts.current.as_ref().ok_or(error!(RiskError::CurrentPoolRequired))?;
            require_keys_eq!(cur.key(), current, RiskError::CurrentPoolRequired);
            require!(logic::pool_cell(cur, now).map_err(math_err)?.is_none(), RiskError::CellOccupied);
            require!(p.window_end > cur.window_end, RiskError::CellOccupied);
        }
        r.pools[i][j] = p.key();
        emit!(PoolRegistered { risk_market: r.key(), i: i as u8, j: j as u8, pool: p.key() });
        Ok(())
    }

    /// Permissionless. Create the market's risk oracle account.
    pub fn init_risk_oracle(ctx: Context<InitRiskOracle>) -> Result<()> {
        let mut o = ctx.accounts.risk_oracle.load_init()?;
        o.version = canary_risk_oracle::VERSION;
        o.risk_market = ctx.accounts.risk_market.key().to_bytes();
        o.feed = ctx.accounts.risk_market.feed.to_bytes();
        Ok(())
    }

    /// Permissionless. Pass the registered pools as remaining accounts in
    /// row-major cell order, skipping empty cells.
    pub fn update_risk<'info>(ctx: Context<'info, UpdateRisk<'info>>) -> Result<()> {
        let clock = Clock::get()?;
        let r = &mut ctx.accounts.risk_market;
        // Boxed: the surface and the score parameters together overflow the 4 KiB stack frame.
        let mut surface = Box::new(Surface::new(r.thresholds(), r.horizons()).map_err(math_err)?);
        let params = Box::new(ScoreParams::default_for(&surface));

        // Start every cell at its baseline with zero depth; live pools overwrite.
        for i in 0..surface.nt() {
            for j in 0..surface.nh() {
                surface.set(i, j, params.baseline[i][j], Fp::ZERO).map_err(math_err)?;
            }
        }
        let mut rem = ctx.remaining_accounts.iter();
        let mut live = 0u8;
        for i in 0..surface.nt() {
            for j in 0..surface.nh() {
                let key = r.pools[i][j];
                if key == Pubkey::default() {
                    continue;
                }
                let ai = rem.next().ok_or(error!(RiskError::MissingPool))?;
                require_keys_eq!(ai.key(), key, RiskError::MissingPool);
                let pool = Account::<Pool>::try_from(ai)?;
                if let Some((p, d)) = logic::pool_cell(&pool, clock.unix_timestamp).map_err(math_err)? {
                    surface.set(i, j, p, d).map_err(math_err)?;
                    live += 1;
                }
            }
        }

        let sig = {
            let f = ctx.accounts.feed.load()?;
            let h = &f.health;
            logic::signals(h.deviation_bps, h.conf_bps, h.last_ts, clock.unix_timestamp, h.divergence_streak)
        };
        let b = feed_risk_score(&surface, &sig, &params).map_err(math_err)?;
        let cp = r.params();
        let mut st = r.load();
        let out = st.step(b.score, clock.slot, &cp).map_err(math_err)?;
        r.save(&st);
        r.last_score = b.score.raw();
        r.last_surface = b.surface.raw();
        r.last_deviation = b.deviation.raw();
        r.last_conf = b.conf.raw();
        r.last_streak = b.streak.raw();
        r.last_stale = b.stale_override as u8;
        r.live_cells = live;
        r.updates = r.updates.saturating_add(1);
        {
            let h_dev = ctx.accounts.feed.load()?.health.deviation_bps;
            let mut o = ctx.accounts.risk_oracle.load_mut()?;
            o.write(r, &surface, h_dev, clock.slot, clock.unix_timestamp);
        }

        emit!(RiskUpdated {
            risk_market: r.key(),
            slot: clock.slot,
            score: b.score.raw(),
            ema: st.ema.raw(),
            surface: b.surface.raw(),
            deviation: b.deviation.raw(),
            conf: b.conf.raw(),
            streak: b.streak.raw(),
            stale_override: b.stale_override,
            live_cells: live,
            state: st.state as u8,
        });
        if out.state_changed() {
            emit!(StateChanged { risk_market: r.key(), slot: clock.slot, from: out.from as u8, to: out.to as u8, ema: st.ema.raw() });
        }
        for c in out.changes() {
            emit!(LimitChanged {
                risk_market: r.key(),
                slot: clock.slot,
                field: c.field as u8,
                old: c.old.raw(),
                new: c.new.raw(),
                target: c.target.raw(),
                state: st.state as u8,
            });
        }
        Ok(())
    }
}

fn math_err(_: MathError) -> Error {
    error!(RiskError::MathError)
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitRiskArgs {
    pub thresholds_bps: Vec<u32>,
    pub horizons_secs: Vec<u32>,
    /// Open interest cap at Normal, in whole quote units.
    pub oi_cap: u64,
    /// Per-account notional cap at Normal, in whole quote units.
    pub account_cap: u64,
}

#[account]
#[derive(InitSpace)]
pub struct RiskMarket {
    pub admin: Pubkey,
    pub feed: Pubkey,
    pub n_thresholds: u8,
    pub n_horizons: u8,
    pub thresholds_bps: [u32; MAX_DIM],
    pub horizons_secs: [u32; MAX_DIM],
    pub pools: [[Pubkey; MAX_DIM]; MAX_DIM],
    pub oi_cap: u64,
    pub account_cap: u64,
    // Controller state.
    pub ema: i128,
    pub state: u8,
    pub pending: u8,
    pub pending_count: u16,
    pub last_slot: u64,
    // Live limits, raw 1e12 fixed point. Read by the perp engine.
    pub max_leverage: i128,
    pub oi_cap_live: i128,
    pub account_cap_live: i128,
    pub margin_mult: i128,
    pub reduce_only: u8,
    // Last score breakdown, for transparency.
    pub last_score: i128,
    pub last_surface: i128,
    pub last_deviation: i128,
    pub last_conf: i128,
    pub last_streak: i128,
    pub last_stale: u8,
    pub live_cells: u8,
    pub updates: u64,
    pub bump: u8,
}

impl RiskMarket {
    pub fn thresholds(&self) -> &[u32] {
        &self.thresholds_bps[..self.n_thresholds as usize]
    }

    pub fn horizons(&self) -> &[u32] {
        &self.horizons_secs[..self.n_horizons as usize]
    }

    /// Controller parameters are derived from the market's caps with the
    /// published defaults, so anyone can recompute every decision.
    pub fn params(&self) -> ControllerParams {
        ControllerParams::default_perp(Fp::from_int(self.oi_cap as i64), Fp::from_int(self.account_cap as i64))
    }

    pub fn raw_limits(&self) -> RawLimits {
        RawLimits {
            max_leverage: self.max_leverage,
            oi_cap: self.oi_cap_live,
            account_cap: self.account_cap_live,
            margin_mult: self.margin_mult,
            reduce_only: self.reduce_only == 1,
        }
    }

    pub fn risk_state(&self) -> RiskState {
        RiskState::from_u8(self.state).unwrap_or(RiskState::Halted)
    }

    pub fn load(&self) -> ControllerState {
        ControllerState {
            ema: Fp(self.ema),
            state: self.risk_state(),
            pending: RiskState::from_u8(self.pending).unwrap_or(RiskState::Halted),
            pending_count: self.pending_count,
            limits: self.raw_limits().into(),
            last_slot: self.last_slot,
            initialized: true,
        }
    }

    pub fn save(&mut self, st: &ControllerState) {
        self.ema = st.ema.raw();
        self.state = st.state as u8;
        self.pending = st.pending as u8;
        self.pending_count = st.pending_count;
        self.last_slot = st.last_slot;
        let l: RawLimits = st.limits.into();
        self.max_leverage = l.max_leverage;
        self.oi_cap_live = l.oi_cap;
        self.account_cap_live = l.account_cap;
        self.margin_mult = l.margin_mult;
        self.reduce_only = l.reduce_only as u8;
    }
}

#[derive(Accounts)]
pub struct InitRiskMarket<'info> {
    #[account(init, payer = admin, space = 8 + RiskMarket::INIT_SPACE, seeds = [b"risk", feed.key().as_ref()], bump)]
    pub risk_market: Box<Account<'info, RiskMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RegisterPool<'info> {
    #[account(mut)]
    pub risk_market: Box<Account<'info, RiskMarket>>,
    pub pool: Box<Account<'info, Pool>>,
    /// The cell's current pool, required when the cell is occupied.
    pub current: Option<Box<Account<'info, Pool>>>,
}

#[derive(Accounts)]
pub struct UpdateRisk<'info> {
    #[account(mut, has_one = feed)]
    pub risk_market: Box<Account<'info, RiskMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    #[account(mut, seeds = [canary_risk_oracle::SEED, risk_market.key().as_ref()], bump)]
    pub risk_oracle: AccountLoader<'info, RiskOracle>,
}

#[derive(Accounts)]
pub struct InitRiskOracle<'info> {
    pub risk_market: Box<Account<'info, RiskMarket>>,
    #[account(init, payer = payer, space = 8 + core::mem::size_of::<RiskOracle>(), seeds = [canary_risk_oracle::SEED, risk_market.key().as_ref()], bump)]
    pub risk_oracle: AccountLoader<'info, RiskOracle>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub system_program: Program<'info, System>,
}

/// Version 1 of the public risk oracle. Same bytes as
/// `canary_risk_oracle::RiskOracleV1`, which is what other programs read
/// (checked in the tests below). Never reorder: add a new version instead.
#[account(zero_copy)]
pub struct RiskOracle {
    pub version: u16,
    pub state: u8,
    pub reduce_only: u8,
    pub n_thresholds: u8,
    pub n_horizons: u8,
    pub stale: u8,
    pub live_cells: u8,
    pub score_bps: u32,
    pub ema_bps: u32,
    pub deviation_bps: u32,
    pub margin_mult_bps: u32,
    pub max_leverage_milli: u64,
    pub oi_cap: u64,
    pub account_cap: u64,
    pub slot: u64,
    pub unix_ts: i64,
    pub risk_market: [u8; 32],
    pub feed: [u8; 32],
    pub thresholds_bps: [u32; MAX_DIM],
    pub horizons_secs: [u32; MAX_DIM],
    pub odds_bps: [[u16; MAX_DIM]; MAX_DIM],
    /// Depth of the first 3 x 3 cells, whole collateral units, row-major.
    /// Taken from the old reserved space, so earlier readers are unaffected.
    pub depth_units: [u32; 9],
    pub _reserved: [u8; 28],
}

/// Fixed point (1e12 = 1.0) to basis points, clamped to [0, 10,000].
fn fp_bps(v: i128) -> u32 {
    (v.max(0) / (canary_math::fixed::SCALE / 10_000)).min(10_000) as u32
}

impl RiskOracle {
    pub fn write(&mut self, r: &RiskMarket, s: &Surface, deviation_bps: u32, slot: u64, ts: i64) {
        let scale = canary_math::fixed::SCALE;
        self.version = canary_risk_oracle::VERSION;
        self.state = r.state;
        self.reduce_only = r.reduce_only;
        self.n_thresholds = r.n_thresholds;
        self.n_horizons = r.n_horizons;
        self.stale = r.last_stale;
        self.live_cells = r.live_cells;
        self.score_bps = fp_bps(r.last_score);
        self.ema_bps = fp_bps(r.ema);
        self.deviation_bps = deviation_bps;
        self.margin_mult_bps = (r.margin_mult.max(0) / (scale / 10_000)).min(u32::MAX as i128) as u32;
        self.max_leverage_milli = (r.max_leverage.max(0) / (scale / 1_000)) as u64;
        self.oi_cap = (r.oi_cap_live.max(0) / scale) as u64;
        self.account_cap = (r.account_cap_live.max(0) / scale) as u64;
        self.slot = slot;
        self.unix_ts = ts;
        self.thresholds_bps = r.thresholds_bps;
        self.horizons_secs = r.horizons_secs;
        for i in 0..MAX_DIM {
            for j in 0..MAX_DIM {
                self.odds_bps[i][j] = fp_bps(s.prob[i][j].raw()) as u16;
            }
        }
        for k in 0..9 {
            let d = s.depth[k / 3][k % 3].raw().max(0) / scale;
            self.depth_units[k] = d.min(u32::MAX as i128) as u32;
        }
    }
}

#[event]
pub struct PoolRegistered {
    pub risk_market: Pubkey,
    pub i: u8,
    pub j: u8,
    pub pool: Pubkey,
}

#[event]
pub struct RiskUpdated {
    pub risk_market: Pubkey,
    pub slot: u64,
    pub score: i128,
    pub ema: i128,
    pub surface: i128,
    pub deviation: i128,
    pub conf: i128,
    pub streak: i128,
    pub stale_override: bool,
    pub live_cells: u8,
    pub state: u8,
}

#[event]
pub struct StateChanged {
    pub risk_market: Pubkey,
    pub slot: u64,
    pub from: u8,
    pub to: u8,
    pub ema: i128,
}

#[event]
pub struct LimitChanged {
    pub risk_market: Pubkey,
    pub slot: u64,
    pub field: u8,
    pub old: i128,
    pub new: i128,
    pub target: i128,
    pub state: u8,
}

#[cfg(test)]
mod oracle_tests {
    use super::*;

    #[test]
    fn layout_matches_the_public_crate() {
        assert_eq!(core::mem::size_of::<RiskOracle>(), core::mem::size_of::<canary_risk_oracle::RiskOracleV1>());
        assert_eq!(canary_risk_oracle::DISCRIMINATOR, *RiskOracle::DISCRIMINATOR);
        assert_eq!(canary_risk_oracle::RISK_CONTROLLER_ID, crate::ID.to_bytes());
        // Write through the program struct, read through the crate.
        let mut o: RiskOracle = anchor_lang::__private::bytemuck::Zeroable::zeroed();
        let mut r_surface = Surface::new(&[200, 500, 1_000], &[900, 3_600, 14_400]).unwrap();
        r_surface.set(2, 2, Fp::from_bps(4_200), Fp::ZERO).unwrap();
        let mut rm = RiskMarket::try_deserialize_unchecked(&mut &[0u8; 8 + RiskMarket::INIT_SPACE][..]).unwrap();
        rm.state = 1;
        rm.n_thresholds = 3;
        rm.n_horizons = 3;
        rm.thresholds_bps[..3].copy_from_slice(&[200, 500, 1_000]);
        rm.horizons_secs[..3].copy_from_slice(&[900, 3_600, 14_400]);
        rm.last_score = Fp::from_bps(2_500).raw();
        rm.ema = Fp::from_bps(1_000).raw();
        rm.max_leverage = Fp::from_f64(12.5).raw();
        rm.oi_cap_live = Fp::from_int(1_000_000).raw();
        rm.margin_mult = Fp::from_f64(1.5).raw();
        o.write(&rm, &r_surface, 37, 99, 1_700);
        let mut data = RiskOracle::DISCRIMINATOR.to_vec();
        data.extend_from_slice(anchor_lang::__private::bytemuck::bytes_of(&o));
        let v = canary_risk_oracle::read(&crate::ID.to_bytes(), &data).unwrap();
        assert_eq!((v.version, v.state, v.score_bps, v.ema_bps, v.deviation_bps), (1, 1, 2_500, 1_000, 37));
        assert_eq!((v.max_leverage_milli, v.oi_cap, v.margin_mult_bps, v.slot), (12_500, 1_000_000, 15_000, 99));
        assert_eq!(v.odds(1_000, 14_400), Some(4_200));
        assert_eq!(canary_risk_oracle::example_ltv_bps(v, 8_000), 6_000);
    }
}

#[error_code]
pub enum RiskError {
    #[msg("Invalid configuration")]
    InvalidConfig,
    #[msg("Cell index out of range")]
    BadCell,
    #[msg("Pool does not match the cell")]
    PoolMismatch,
    #[msg("Pool is not tradable")]
    PoolNotTradable,
    #[msg("Cell is occupied by an informative pool")]
    CellOccupied,
    #[msg("The cell's current pool must be supplied")]
    CurrentPoolRequired,
    #[msg("Registered pool missing from remaining accounts")]
    MissingPool,
    #[msg("Risk math error")]
    MathError,
}
