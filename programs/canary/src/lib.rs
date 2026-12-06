//! # canary
//!
//! Prediction markets on oracle divergence. Each pool asks: "will the
//! trading feed deviate from the independent reference by at least
//! `threshold_bps` during `[window_start, window_end)`?" Pools are priced by
//! a dynamic pm-AMM (see `canary_math::amm::pmamm`) and settle from the
//! oracle aggregator's per-window maximum deviation, which is measured
//! against the Switchboard reference, never the protected feed alone.
//!
//! Everything after pool creation is permissionless: trading, settlement,
//! redemption and the monotonicity arbitrage `arb_rebalance`.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, Mint, MintTo, Token, TokenAccount, Transfer};
use canary_math::amm::Side;
use canary_math::{Fp, MathError};
use oracle_aggregator::MarketFeed;

pub mod backend;
pub mod book;
use book::{Book, Outcome};

declare_id!("2VxK5A71vnb4D6poxRtmLTT3F98cXbFDbuxc4GMK7qMg");

pub const STATUS_OPEN: u8 = 0;
pub const STATUS_FROZEN: u8 = 1;
pub const STATUS_SETTLED: u8 = 2;

#[program]
pub mod canary {
    use super::*;

    pub fn create_pool(ctx: Context<CreatePool>, args: CreateArgs) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(args.threshold_bps >= 10 && args.threshold_bps <= 10_000, CanaryError::InvalidConfig);
        require!(args.freeze_secs >= 0 && args.max_trade_bps > 0 && args.max_trade_bps <= 10_000, CanaryError::InvalidConfig);
        require!(args.init_price_bps >= 10 && args.init_price_bps <= 9_990, CanaryError::InvalidConfig);
        require!(now < args.window_end - args.freeze_secs, CanaryError::Frozen);
        {
            let feed = ctx.accounts.feed.load()?;
            let (_, finalized, _) = feed
                .window_result(args.window_index as usize, args.window_start, args.window_end)
                .ok_or(error!(CanaryError::UnknownWindow))?;
            require!(!finalized, CanaryError::UnknownWindow);
        }

        let (bk, deposit) =
            Book::open(Fp::from_int(args.liquidity as i64), Fp::from_bps(args.init_price_bps as i64), now, args.window_end)
                .map_err(math_err)?;

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.creator_collateral.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.creator.to_account_info(),
                },
            ),
            deposit,
        )?;

        let p = &mut ctx.accounts.pool;
        p.feed = ctx.accounts.feed.key();
        p.creator = ctx.accounts.creator.key();
        p.collateral_mint = ctx.accounts.collateral_mint.key();
        p.yes_mint = ctx.accounts.yes_mint.key();
        p.no_mint = ctx.accounts.no_mint.key();
        p.vault = ctx.accounts.vault.key();
        p.threshold_bps = args.threshold_bps;
        p.window_index = args.window_index;
        p.window_start = args.window_start;
        p.window_end = args.window_end;
        p.freeze_secs = args.freeze_secs;
        p.max_trade_bps = args.max_trade_bps;
        p.status = STATUS_OPEN;
        p.outcome = 0;
        p.bump = ctx.bumps.pool;
        p.amm_kind = backend::AMM_NATIVE_PM;
        p.amm_program = Pubkey::default();
        backend::store(p, &bk)?;
        emit!(PoolCreated {
            pool: p.key(),
            feed: p.feed,
            threshold_bps: p.threshold_bps,
            window_start: p.window_start,
            window_end: p.window_end,
            liquidity: args.liquidity,
            deposit,
        });
        Ok(())
    }

    pub fn buy(ctx: Context<Trade>, side: u8, shares: u64, max_cost: u64) -> Result<()> {
        let side = to_side(side)?;
        let now = Clock::get()?.unix_timestamp;
        let pool = &ctx.accounts.pool;
        pool.require_tradable(now)?;
        let mut bk = backend::load(pool)?;
        bk.decay_to(now).map_err(math_err)?;
        require!(shares > 0, CanaryError::InvalidAmount);
        require!(shares <= bk.max_trade_shares(pool.max_trade()).map_err(math_err)?, CanaryError::TradeTooLarge);
        let fill = bk.buy(side, shares, max_cost).map_err(math_err)?;

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.trader_collateral.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.trader.to_account_info(),
                },
            ),
            fill.collateral,
        )?;
        let (mint, to) = ctx.accounts.side_accounts(side);
        let seeds = ctx.accounts.pool.seeds();
        let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        token::mint_to(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                MintTo { mint, to, authority: ctx.accounts.pool.to_account_info() },
                &[seeds],
            ),
            shares,
        )?;
        let pool = &mut ctx.accounts.pool;
        backend::store(pool, &bk)?;
        pool.volume = pool.volume.saturating_add(fill.collateral);
        emit!(Traded::new(pool.key(), &bk, side, true, fill));
        Ok(())
    }

    pub fn sell(ctx: Context<Trade>, side: u8, shares: u64, min_out: u64) -> Result<()> {
        let side = to_side(side)?;
        let now = Clock::get()?.unix_timestamp;
        let pool = &ctx.accounts.pool;
        pool.require_tradable(now)?;
        let mut bk = backend::load(pool)?;
        bk.decay_to(now).map_err(math_err)?;
        require!(shares > 0, CanaryError::InvalidAmount);
        require!(shares <= bk.max_trade_shares(pool.max_trade()).map_err(math_err)?, CanaryError::TradeTooLarge);
        let fill = bk.sell(side, shares, min_out).map_err(math_err)?;

        let (mint, from) = ctx.accounts.side_accounts(side);
        token::burn(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Burn { mint, from, authority: ctx.accounts.trader.to_account_info() },
            ),
            shares,
        )?;
        let seeds = ctx.accounts.pool.seeds();
        let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.trader_collateral.to_account_info(),
                    authority: ctx.accounts.pool.to_account_info(),
                },
                &[seeds],
            ),
            fill.collateral,
        )?;
        let pool = &mut ctx.accounts.pool;
        backend::store(pool, &bk)?;
        pool.volume = pool.volume.saturating_add(fill.collateral);
        emit!(Traded::new(pool.key(), &bk, side, false, fill));
        Ok(())
    }

    /// Permissionless. Marks the pool frozen once the pre-expiry freeze has
    /// started. Trading checks the clock anyway; this makes the state
    /// visible to indexers and the UI.
    pub fn freeze(ctx: Context<Freeze>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let p = &mut ctx.accounts.pool;
        require!(p.status == STATUS_OPEN, CanaryError::NotOpen);
        require!(now >= p.window_end - p.freeze_secs, CanaryError::NotYetFrozen);
        p.status = STATUS_FROZEN;
        emit!(PoolFrozen { pool: p.key(), at: now });
        Ok(())
    }

    /// Permissionless. Settles from the aggregator's window record once an
    /// observation at or after `window_end` exists.
    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        let p = &mut ctx.accounts.pool;
        require!(p.status != STATUS_SETTLED, CanaryError::AlreadySettled);
        let feed = ctx.accounts.feed.load()?;
        let (max_dev, finalized, gap) = feed
            .window_result(p.window_index as usize, p.window_start, p.window_end)
            .ok_or(error!(CanaryError::UnknownWindow))?;
        require!(finalized, CanaryError::WindowOpen);
        let gap_limit = feed.max_gap_secs.clamp(0, u32::MAX as i64) as u32;
        let outcome = book::resolve(max_dev, gap, p.threshold_bps, gap_limit);
        p.status = STATUS_SETTLED;
        p.outcome = outcome_code(outcome);
        p.settled_max_dev_bps = max_dev;
        emit!(PoolSettled { pool: p.key(), outcome: p.outcome, max_dev_bps: max_dev, max_gap_secs: gap });
        Ok(())
    }

    /// Burn outcome tokens for collateral after settlement.
    pub fn redeem(ctx: Context<Trade>, side: u8, amount: u64) -> Result<()> {
        let side = to_side(side)?;
        let p = &ctx.accounts.pool;
        require!(p.status == STATUS_SETTLED, CanaryError::NotSettled);
        let pay = book::payout(p.outcome()?, side, amount).map_err(math_err)?;
        let (mint, from) = ctx.accounts.side_accounts(side);
        token::burn(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Burn { mint, from, authority: ctx.accounts.trader.to_account_info() },
            ),
            amount,
        )?;
        if pay > 0 {
            let seeds = ctx.accounts.pool.seeds();
            let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    Transfer {
                        from: ctx.accounts.vault.to_account_info(),
                        to: ctx.accounts.trader_collateral.to_account_info(),
                        authority: ctx.accounts.pool.to_account_info(),
                    },
                    &[seeds],
                ),
                pay,
            )?;
        }
        emit!(Redeemed { pool: ctx.accounts.pool.key(), side: side as u8, amount, paid: pay });
        Ok(())
    }

    /// The liquidity provider collects its claims and the pool's reserves.
    pub fn claim_lp(ctx: Context<ClaimLp>) -> Result<()> {
        let p = &ctx.accounts.pool;
        require!(p.status == STATUS_SETTLED, CanaryError::NotSettled);
        require!(p.lp_claimed == 0, CanaryError::AlreadyClaimed);
        let mut bk = backend::load(p)?;
        bk.decay_to(p.window_end).map_err(math_err)?;
        let pay = bk.lp_payout(p.outcome()?).map_err(math_err)?;
        let seeds = p.seeds();
        let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.creator_collateral.to_account_info(),
                    authority: ctx.accounts.pool.to_account_info(),
                },
                &[seeds],
            ),
            pay,
        )?;
        ctx.accounts.pool.lp_claimed = 1;
        emit!(LpClaimed { pool: ctx.accounts.pool.key(), paid: pay });
        Ok(())
    }

    /// Permissionless monotonicity arbitrage. `strict` asks a harder question
    /// than `loose` (higher threshold, window inside the other's window, same
    /// feed), so P(strict) must not exceed P(loose). When it does, buying
    /// `shares` NO on `strict` and YES on `loose` pays at least `shares` in
    /// every non-void outcome. The instruction executes both legs and fails
    /// unless the combined cost is below `shares` and `max_total_cost`.
    pub fn arb_rebalance(ctx: Context<Arb>, shares: u64, max_total_cost: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let (s, l) = (&ctx.accounts.strict, &ctx.accounts.loose);
        require_keys_eq!(s.feed, l.feed, CanaryError::NotComparable);
        require!(
            s.threshold_bps >= l.threshold_bps && s.window_start >= l.window_start && s.window_end <= l.window_end,
            CanaryError::NotComparable
        );
        s.require_tradable(now)?;
        l.require_tradable(now)?;
        let (mut bs, mut bl) = (backend::load(s)?, backend::load(l)?);
        bs.decay_to(now).map_err(math_err)?;
        bl.decay_to(now).map_err(math_err)?;
        require!(bs.price_yes().map_err(math_err)? > bl.price_yes().map_err(math_err)?, CanaryError::NoViolation);
        require!(shares <= bs.max_trade_shares(s.max_trade()).map_err(math_err)?, CanaryError::TradeTooLarge);
        require!(shares <= bl.max_trade_shares(l.max_trade()).map_err(math_err)?, CanaryError::TradeTooLarge);
        let fs = bs.buy(Side::No, shares, u64::MAX).map_err(math_err)?;
        let fl = bl.buy(Side::Yes, shares, u64::MAX).map_err(math_err)?;
        let total = fs.collateral.checked_add(fl.collateral).ok_or(error!(CanaryError::MathOverflow))?;
        require!(total < shares && total <= max_total_cost, CanaryError::NoViolation);

        let a = &ctx.accounts;
        for (vault, c) in [(&a.strict_vault, fs.collateral), (&a.loose_vault, fl.collateral)] {
            token::transfer(
                CpiContext::new(
                    a.token_program.key(),
                    Transfer {
                        from: a.trader_collateral.to_account_info(),
                        to: vault.to_account_info(),
                        authority: a.trader.to_account_info(),
                    },
                ),
                c,
            )?;
        }
        let ss = a.strict.seeds();
        let ss: &[&[u8]] = &ss.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        token::mint_to(
            CpiContext::new_with_signer(
                a.token_program.key(),
                MintTo { mint: a.strict_no_mint.to_account_info(), to: a.trader_strict_no.to_account_info(), authority: a.strict.to_account_info() },
                &[ss],
            ),
            shares,
        )?;
        let ls = a.loose.seeds();
        let ls: &[&[u8]] = &ls.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        token::mint_to(
            CpiContext::new_with_signer(
                a.token_program.key(),
                MintTo { mint: a.loose_yes_mint.to_account_info(), to: a.trader_loose_yes.to_account_info(), authority: a.loose.to_account_info() },
                &[ls],
            ),
            shares,
        )?;
        let (sk, lk) = (ctx.accounts.strict.key(), ctx.accounts.loose.key());
        backend::store(&mut ctx.accounts.strict, &bs)?;
        backend::store(&mut ctx.accounts.loose, &bl)?;
        emit!(Arbitraged { strict: sk, loose: lk, shares, cost: total });
        Ok(())
    }
}

fn to_side(s: u8) -> Result<Side> {
    match s {
        0 => Ok(Side::Yes),
        1 => Ok(Side::No),
        _ => err!(CanaryError::InvalidSide),
    }
}

fn outcome_code(o: Outcome) -> u8 {
    match o {
        Outcome::Open => 0,
        Outcome::Yes => 1,
        Outcome::No => 2,
        Outcome::Void => 3,
    }
}

fn math_err(e: MathError) -> Error {
    match e {
        MathError::SlippageExceeded => error!(CanaryError::Slippage),
        MathError::InsufficientLiquidity => error!(CanaryError::InsufficientLiquidity),
        MathError::Insolvent => error!(CanaryError::Insolvent),
        _ => error!(CanaryError::MathOverflow),
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CreateArgs {
    pub threshold_bps: u32,
    pub window_index: u8,
    pub window_start: i64,
    pub window_end: i64,
    /// Starting pm-AMM liquidity L0, in whole collateral units.
    pub liquidity: u64,
    pub init_price_bps: u32,
    pub freeze_secs: i64,
    /// Largest single trade as a share of current liquidity, in bps.
    pub max_trade_bps: u32,
}

#[account]
#[derive(InitSpace)]
pub struct Pool {
    pub feed: Pubkey,
    pub creator: Pubkey,
    pub collateral_mint: Pubkey,
    pub yes_mint: Pubkey,
    pub no_mint: Pubkey,
    pub vault: Pubkey,
    pub threshold_bps: u32,
    pub window_index: u8,
    pub window_start: i64,
    pub window_end: i64,
    pub freeze_secs: i64,
    pub max_trade_bps: u32,
    // pm-AMM state, raw 1e12 fixed point.
    pub l0: i128,
    pub u: i128,
    pub x: i128,
    pub y: i128,
    pub t_start: i64,
    pub now: i64,
    pub sets: i128,
    pub lp_yes: i128,
    pub lp_no: i128,
    pub volume: u64,
    pub status: u8,
    pub outcome: u8,
    pub settled_max_dev_bps: u32,
    pub lp_claimed: u8,
    /// Market maker backend (see `backend`): 0 = native pm-AMM.
    pub amm_kind: u8,
    /// External AMM program when `amm_kind` is `AMM_EXTERNAL`; default otherwise.
    pub amm_program: Pubkey,
    pub bump: u8,
}

impl Pool {
    pub fn load_book(&self) -> Book {
        Book {
            amm: canary_math::amm::pmamm::PmAmm {
                l0: Fp(self.l0),
                u: Fp(self.u),
                x: Fp(self.x),
                y: Fp(self.y),
                t_start: self.t_start,
                t_end: self.window_end,
                now: self.now,
            },
            sets: Fp(self.sets),
            lp_yes: Fp(self.lp_yes),
            lp_no: Fp(self.lp_no),
        }
    }

    pub fn store(&mut self, b: &Book) {
        self.l0 = b.amm.l0.raw();
        self.u = b.amm.u.raw();
        self.x = b.amm.x.raw();
        self.y = b.amm.y.raw();
        self.t_start = b.amm.t_start;
        self.now = b.amm.now;
        self.sets = b.sets.raw();
        self.lp_yes = b.lp_yes.raw();
        self.lp_no = b.lp_no.raw();
    }

    pub fn max_trade(&self) -> Fp {
        Fp::from_bps(self.max_trade_bps as i64)
    }

    pub fn require_tradable(&self, now: i64) -> Result<()> {
        require!(self.status == STATUS_OPEN, CanaryError::NotOpen);
        require!(now < self.window_end - self.freeze_secs, CanaryError::Frozen);
        Ok(())
    }

    pub fn outcome(&self) -> Result<Outcome> {
        Ok(match self.outcome {
            1 => Outcome::Yes,
            2 => Outcome::No,
            3 => Outcome::Void,
            _ => return err!(CanaryError::NotSettled),
        })
    }

    pub fn seeds(&self) -> [Vec<u8>; 6] {
        [
            b"pool".to_vec(),
            self.feed.to_bytes().to_vec(),
            self.threshold_bps.to_le_bytes().to_vec(),
            self.window_start.to_le_bytes().to_vec(),
            self.window_end.to_le_bytes().to_vec(),
            vec![self.bump],
        ]
    }
}

#[derive(Accounts)]
#[instruction(args: CreateArgs)]
pub struct CreatePool<'info> {
    #[account(
        init,
        payer = creator,
        space = 8 + Pool::INIT_SPACE,
        seeds = [b"pool", feed.key().as_ref(), &args.threshold_bps.to_le_bytes(), &args.window_start.to_le_bytes(), &args.window_end.to_le_bytes()],
        bump
    )]
    pub pool: Box<Account<'info, Pool>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = creator, seeds = [b"yes", pool.key().as_ref()], bump, mint::decimals = collateral_mint.decimals, mint::authority = pool)]
    pub yes_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = creator, seeds = [b"no", pool.key().as_ref()], bump, mint::decimals = collateral_mint.decimals, mint::authority = pool)]
    pub no_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = creator, seeds = [b"vault", pool.key().as_ref()], bump, token::mint = collateral_mint, token::authority = pool)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = collateral_mint, token::authority = creator)]
    pub creator_collateral: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub creator: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Trade<'info> {
    #[account(mut, has_one = vault, has_one = yes_mint, has_one = no_mint)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub yes_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub no_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = pool.collateral_mint, token::authority = trader)]
    pub trader_collateral: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = yes_mint, token::authority = trader)]
    pub trader_yes: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = no_mint, token::authority = trader)]
    pub trader_no: Box<Account<'info, TokenAccount>>,
    pub trader: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

impl<'info> Trade<'info> {
    fn side_accounts(&self, side: Side) -> (AccountInfo<'info>, AccountInfo<'info>) {
        match side {
            Side::Yes => (self.yes_mint.to_account_info(), self.trader_yes.to_account_info()),
            Side::No => (self.no_mint.to_account_info(), self.trader_no.to_account_info()),
        }
    }
}

#[derive(Accounts)]
pub struct Freeze<'info> {
    #[account(mut)]
    pub pool: Box<Account<'info, Pool>>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut, has_one = feed)]
    pub pool: Box<Account<'info, Pool>>,
    pub feed: AccountLoader<'info, MarketFeed>,
}

#[derive(Accounts)]
pub struct ClaimLp<'info> {
    #[account(mut, has_one = vault, has_one = creator)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = pool.collateral_mint)]
    pub creator_collateral: Box<Account<'info, TokenAccount>>,
    pub creator: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Arb<'info> {
    #[account(mut, constraint = strict.vault == strict_vault.key(), constraint = strict.no_mint == strict_no_mint.key())]
    pub strict: Box<Account<'info, Pool>>,
    #[account(mut, constraint = loose.vault == loose_vault.key(), constraint = loose.yes_mint == loose_yes_mint.key(), constraint = loose.collateral_mint == strict.collateral_mint)]
    pub loose: Box<Account<'info, Pool>>,
    #[account(mut)]
    pub strict_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub loose_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub strict_no_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub loose_yes_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = strict.collateral_mint, token::authority = trader)]
    pub trader_collateral: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = strict_no_mint, token::authority = trader)]
    pub trader_strict_no: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = loose_yes_mint, token::authority = trader)]
    pub trader_loose_yes: Box<Account<'info, TokenAccount>>,
    pub trader: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[event]
pub struct PoolCreated {
    pub pool: Pubkey,
    pub feed: Pubkey,
    pub threshold_bps: u32,
    pub window_start: i64,
    pub window_end: i64,
    pub liquidity: u64,
    pub deposit: u64,
}

#[event]
pub struct Traded {
    pub pool: Pubkey,
    pub side: u8,
    pub buy: bool,
    pub shares: u64,
    pub collateral: u64,
    /// YES price after the trade, in bps.
    pub price_yes_bps: u32,
}

impl Traded {
    fn new(pool: Pubkey, bk: &Book, side: Side, buy: bool, f: book::Fill) -> Self {
        let p = bk.price_yes().map(|p| p.to_bps()).unwrap_or(0).clamp(0, 10_000) as u32;
        Traded { pool, side: side as u8, buy, shares: f.shares, collateral: f.collateral, price_yes_bps: p }
    }
}

#[event]
pub struct PoolFrozen {
    pub pool: Pubkey,
    pub at: i64,
}

#[event]
pub struct PoolSettled {
    pub pool: Pubkey,
    pub outcome: u8,
    pub max_dev_bps: u32,
    pub max_gap_secs: u32,
}

#[event]
pub struct Redeemed {
    pub pool: Pubkey,
    pub side: u8,
    pub amount: u64,
    pub paid: u64,
}

#[event]
pub struct LpClaimed {
    pub pool: Pubkey,
    pub paid: u64,
}

#[event]
pub struct Arbitraged {
    pub strict: Pubkey,
    pub loose: Pubkey,
    pub shares: u64,
    pub cost: u64,
}

#[error_code]
pub enum CanaryError {
    #[msg("This pool's AMM backend is not available in this build")]
    AmmBackendUnavailable,
    #[msg("Invalid configuration")]
    InvalidConfig,
    #[msg("Window not registered with the oracle aggregator, or already finalized")]
    UnknownWindow,
    #[msg("Window has not finished")]
    WindowOpen,
    #[msg("Trading is frozen before expiry")]
    Frozen,
    #[msg("Freeze has not started")]
    NotYetFrozen,
    #[msg("Pool is not open")]
    NotOpen,
    #[msg("Pool already settled")]
    AlreadySettled,
    #[msg("Pool not settled")]
    NotSettled,
    #[msg("LP already claimed")]
    AlreadyClaimed,
    #[msg("Side must be 0 (YES) or 1 (NO)")]
    InvalidSide,
    #[msg("Amount must be positive")]
    InvalidAmount,
    #[msg("Trade exceeds the per-trade cap")]
    TradeTooLarge,
    #[msg("Slippage limit exceeded")]
    Slippage,
    #[msg("Not enough liquidity")]
    InsufficientLiquidity,
    #[msg("Solvency check failed")]
    Insolvent,
    #[msg("Pools are not comparable")]
    NotComparable,
    #[msg("No monotonicity violation to arbitrage")]
    NoViolation,
    #[msg("Arithmetic overflow")]
    MathOverflow,
}
