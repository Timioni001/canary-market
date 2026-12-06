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

    /// Permissionless. Pass the registered pools as remaining accounts in
    /// row-major cell order, skipping empty cells.
    pub fn update_risk<'info>(ctx: Context<'info, UpdateRisk<'info>>) -> Result<()> {
        let clock = Clock::get()?;
        let r = &mut ctx.accounts.risk_market;
        let mut surface = Surface::new(r.thresholds(), r.horizons()).map_err(math_err)?;
        let params = ScoreParams::default_for(&surface);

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
