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
//!
//! YES and NO are SPL tokens. `split` turns collateral into a complete set
//! (one YES and one NO), `merge` turns a set back into collateral and
//! `redeem` pays winners after settlement. `merge_nested` exploits the
//! grid: at one horizon, YES on a larger drift implies YES on every
//! smaller one, so NO on the strict pool plus YES on the loose pool always
//! pays at least one unit and merges into collateral at once. An escrowed
//! order book (`clob`) matches orders directly, by minting a set or by
//! merging one. If the oracle never records a window, the pool settles
//! through the optimistic resolution fallback (`resolution`). In Desert
//! Mode every open pool freezes and settles on its existing rules.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, CloseAccount, Mint, MintTo, Token, TokenAccount, Transfer};
use canary_math::amm::Side;
use canary_math::{Fp, MathError};
use oracle_aggregator::MarketFeed;

pub mod backend;
pub mod book;
pub mod clob;
pub mod resolution;
use book::{Book, Outcome};
use resolution::*;

declare_id!("3Mqz3BsNzT4fNBkALBh9pXUc92bFiamWBzmgCWdsubPx");

pub const STATUS_OPEN: u8 = 0;
pub const STATUS_FROZEN: u8 = 1;
pub const STATUS_SETTLED: u8 = 2;

/// The perp engine, whose Exchange account carries the Desert Mode flag.
pub const PERP_ENGINE_ID: Pubkey = pubkey!("4wPL4GWm4nXnivfZYpVKxQ4Rcwh362C7AygDs5cAB3ph");
/// sha256("account:Exchange")[..8].
pub const EXCHANGE_DISCRIMINATOR: [u8; 8] = [30, 200, 220, 149, 3, 61, 104, 50];
/// `perp_engine::DESERT_FLAG_OFFSET` (checked by a test in keeper_registry,
/// which depends on both programs).
pub const EXCHANGE_DESERT_OFFSET: usize = 241;
/// The keeper registry, whose registry PDA signs vote results.
pub const KEEPER_REGISTRY_ID: Pubkey = pubkey!("5TxNXmTgDPfpR4yWRW1VTHnfm3Xkae3C3q5nRb6TRYRy");

/// Settled by the oracle window, by an undisputed proposal, or by vote.
pub const VIA_ORACLE: u8 = 0;
pub const VIA_PROPOSAL: u8 = 1;
pub const VIA_VOTE: u8 = 2;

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
        p.settled_via = VIA_ORACLE;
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
        require!(p.nests_open == 0, CanaryError::NestOpen);
        let mut bk = backend::load(p)?;
        bk.decay_to(p.window_end).map_err(math_err)?;
        // Plus what is left of the surplus from nested merges.
        let leftover = nest_surplus(p.outcome, p.nest_out).saturating_sub(p.nest_out_paid);
        let pay = bk.lp_payout(p.outcome()?).map_err(math_err)?.checked_add(leftover).ok_or(error!(CanaryError::MathOverflow))?;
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

    // ----- Desert Mode -----

    /// Permissionless: once the perp exchange is in Desert Mode, freeze an
    /// open pool. It then settles on its existing rules.
    pub fn desert_freeze(ctx: Context<DesertFreeze>) -> Result<()> {
        let ex = &ctx.accounts.exchange;
        require_keys_eq!(*ex.owner, PERP_ENGINE_ID, CanaryError::NotDesert);
        let d = ex.try_borrow_data()?;
        require!(d.len() > EXCHANGE_DESERT_OFFSET && d[..8] == EXCHANGE_DISCRIMINATOR, CanaryError::NotDesert);
        require!(d[EXCHANGE_DESERT_OFFSET] == 1, CanaryError::NotDesert);
        let p = &mut ctx.accounts.pool;
        require!(p.status == STATUS_OPEN, CanaryError::NotOpen);
        p.status = STATUS_FROZEN;
        emit!(PoolFrozen { pool: p.key(), at: Clock::get()?.unix_timestamp });
        Ok(())
    }

    // ----- Complete sets -----

    /// Collateral in, one YES and one NO per unit out.
    pub fn split(ctx: Context<Trade>, amount: u64) -> Result<()> {
        require!(amount > 0, CanaryError::InvalidAmount);
        require!(ctx.accounts.pool.status != STATUS_SETTLED, CanaryError::AlreadySettled);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.trader_collateral.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.trader.to_account_info(),
                },
            ),
            amount,
        )?;
        let seeds = ctx.accounts.pool.seeds();
        let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        for (mint, to) in [
            (ctx.accounts.yes_mint.to_account_info(), ctx.accounts.trader_yes.to_account_info()),
            (ctx.accounts.no_mint.to_account_info(), ctx.accounts.trader_no.to_account_info()),
        ] {
            token::mint_to(
                CpiContext::new_with_signer(ctx.accounts.token_program.key(), MintTo { mint, to, authority: ctx.accounts.pool.to_account_info() }, &[seeds]),
                amount,
            )?;
        }
        add_sets(&mut ctx.accounts.pool, amount as i64)?;
        emit!(SetsChanged { pool: ctx.accounts.pool.key(), amount: amount as i64 });
        Ok(())
    }

    /// One YES and one NO per unit in, collateral out. Any time.
    pub fn merge(ctx: Context<Trade>, amount: u64) -> Result<()> {
        require!(amount > 0, CanaryError::InvalidAmount);
        for (mint, from) in [
            (ctx.accounts.yes_mint.to_account_info(), ctx.accounts.trader_yes.to_account_info()),
            (ctx.accounts.no_mint.to_account_info(), ctx.accounts.trader_no.to_account_info()),
        ] {
            token::burn(CpiContext::new(ctx.accounts.token_program.key(), Burn { mint, from, authority: ctx.accounts.trader.to_account_info() }), amount)?;
        }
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
            amount,
        )?;
        add_sets(&mut ctx.accounts.pool, -(amount as i64))?;
        emit!(SetsChanged { pool: ctx.accounts.pool.key(), amount: -(amount as i64) });
        Ok(())
    }

    /// Grid linkage. `strict` and `loose` share feed and window and strict
    /// has the higher threshold, so YES(strict) implies YES(loose) and
    /// NO(strict) + YES(loose) pays at least one unit in every outcome.
    /// Burn `amount` of each and receive `amount` collateral now from the
    /// loose pool. The strict pool owes the loose pool exactly what its
    /// over-issued NO side needs, moved by `settle_nest` after settlement.
    pub fn merge_nested(ctx: Context<MergeNested>, amount: u64) -> Result<()> {
        require!(amount > 0 && amount % 2 == 0, CanaryError::InvalidAmount);
        let (s, l) = (&ctx.accounts.strict, &ctx.accounts.loose);
        require_keys_eq!(s.feed, l.feed, CanaryError::NotComparable);
        require!(
            s.threshold_bps > l.threshold_bps && s.window_start == l.window_start && s.window_end == l.window_end,
            CanaryError::NotComparable
        );
        require!(s.status != STATUS_SETTLED && l.status != STATUS_SETTLED, CanaryError::AlreadySettled);
        let a = &ctx.accounts;
        token::burn(CpiContext::new(a.token_program.key(), Burn { mint: a.strict_no_mint.to_account_info(), from: a.trader_strict_no.to_account_info(), authority: a.trader.to_account_info() }), amount)?;
        token::burn(CpiContext::new(a.token_program.key(), Burn { mint: a.loose_yes_mint.to_account_info(), from: a.trader_loose_yes.to_account_info(), authority: a.trader.to_account_info() }), amount)?;
        let ls = a.loose.seeds();
        let ls: &[&[u8]] = &ls.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        token::transfer(
            CpiContext::new_with_signer(
                a.token_program.key(),
                Transfer { from: a.loose_vault.to_account_info(), to: a.trader_collateral.to_account_info(), authority: a.loose.to_account_info() },
                &[ls],
            ),
            amount,
        )?;
        let (sk, lk) = (ctx.accounts.strict.key(), ctx.accounts.loose.key());
        let n = &mut ctx.accounts.nest;
        if n.amount == 0 && !n.settled {
            n.strict = sk;
            n.loose = lk;
            n.bump = ctx.bumps.nest;
            ctx.accounts.strict.nests_open += 1;
            ctx.accounts.loose.nests_open += 1;
        }
        require!(!n.settled, CanaryError::AlreadySettled);
        n.amount = n.amount.checked_add(amount).ok_or(error!(CanaryError::MathOverflow))?;
        let l = &mut ctx.accounts.loose;
        // Loose: the burned YES leaves with the paid collateral; its NO side
        // is over-issued by `amount` until the nest settles.
        add_sets(l, -(amount as i64))?;
        l.nest_in = l.nest_in.checked_add(amount).ok_or(error!(CanaryError::MathOverflow))?;
        let s = &mut ctx.accounts.strict;
        s.nest_out = s.nest_out.checked_add(amount).ok_or(error!(CanaryError::MathOverflow))?;
        emit!(NestedMerged { strict: sk, loose: lk, amount });
        Ok(())
    }

    /// Permissionless once both pools settled: move what the strict pool
    /// owes the loose pool for their nested merges.
    pub fn settle_nest(ctx: Context<SettleNest>) -> Result<()> {
        let (s, l) = (&ctx.accounts.strict, &ctx.accounts.loose);
        require!(s.status == STATUS_SETTLED && l.status == STATUS_SETTLED, CanaryError::NotSettled);
        require!(!ctx.accounts.nest.settled, CanaryError::AlreadySettled);
        let owed = nest_transfer(l.outcome, ctx.accounts.nest.amount);
        if owed > 0 {
            let ss = s.seeds();
            let ss: &[&[u8]] = &ss.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    Transfer {
                        from: ctx.accounts.strict_vault.to_account_info(),
                        to: ctx.accounts.loose_vault.to_account_info(),
                        authority: ctx.accounts.strict.to_account_info(),
                    },
                    &[ss],
                ),
                owed,
            )?;
        }
        ctx.accounts.nest.settled = true;
        let s = &mut ctx.accounts.strict;
        s.nest_out_paid += owed;
        s.nests_open -= 1;
        ctx.accounts.loose.nests_open -= 1;
        emit!(NestSettled { strict: s.key(), loose: ctx.accounts.loose.key(), paid: owed });
        Ok(())
    }

    // ----- Escrowed order book -----

    /// Rest an order. A buy escrows `size * price / 10 000` collateral, a
    /// sell escrows `size` outcome tokens, both in a PDA token account.
    pub fn place_canary_order(ctx: Context<PlaceCanaryOrder>, nonce: u64, side: u8, buy: bool, price_bps: u16, size: u64) -> Result<()> {
        require!(side <= 1 && clob::valid_order(price_bps, size), CanaryError::InvalidAmount);
        let p = &ctx.accounts.pool;
        p.require_tradable(Clock::get()?.unix_timestamp)?;
        let want = if buy { p.collateral_mint } else if side == 0 { p.yes_mint } else { p.no_mint };
        require_keys_eq!(ctx.accounts.escrow_mint.key(), want, CanaryError::InvalidSide);
        let amount = if buy { clob::cost(size, price_bps).map_err(math_err)? } else { size };
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.owner_source.to_account_info(),
                    to: ctx.accounts.escrow.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            amount,
        )?;
        let o = &mut ctx.accounts.order;
        o.pool = p.key();
        o.owner = ctx.accounts.owner.key();
        o.nonce = nonce;
        o.side = side;
        o.buy = buy;
        o.price_bps = price_bps;
        o.remaining = size;
        o.escrow = ctx.accounts.escrow.key();
        o.bump = ctx.bumps.order;
        emit!(CanaryOrderPlaced { order: o.key(), pool: o.pool, owner: o.owner, side, buy, price_bps, size });
        Ok(())
    }

    /// Return the escrow and close the order.
    pub fn cancel_canary_order(ctx: Context<CancelCanaryOrder>) -> Result<()> {
        let o = &ctx.accounts.order;
        let nonce = o.nonce.to_le_bytes();
        let seeds: &[&[u8]] = &[b"order", o.pool.as_ref(), o.owner.as_ref(), &nonce, &[o.bump]];
        let left = ctx.accounts.escrow.amount;
        if left > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    Transfer { from: ctx.accounts.escrow.to_account_info(), to: ctx.accounts.owner_dest.to_account_info(), authority: ctx.accounts.order.to_account_info() },
                    &[seeds],
                ),
                left,
            )?;
        }
        token::close_account(CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            CloseAccount { account: ctx.accounts.escrow.to_account_info(), destination: ctx.accounts.owner.to_account_info(), authority: ctx.accounts.order.to_account_info() },
            &[seeds],
        ))?;
        emit!(CanaryOrderCancelled { order: ctx.accounts.order.key(), returned: left });
        Ok(())
    }

    /// Permissionless matcher: `kind` 0 direct, 1 mint, 2 merge (see
    /// `clob`). Only escrowed balances move.
    pub fn match_canary_orders(ctx: Context<MatchCanaryOrders>, kind: u8, size: u64) -> Result<()> {
        let a = &ctx.accounts;
        let (oa, ob) = (&a.order_a, &a.order_b);
        let pool = &a.pool;
        require!(oa.pool == pool.key() && ob.pool == pool.key(), CanaryError::NotComparable);
        require!(oa.key() != ob.key(), CanaryError::NotComparable);
        if kind != clob::MATCH_MERGE {
            pool.require_tradable(Clock::get()?.unix_timestamp)?;
        }
        let va = clob::OrderView { side: oa.side, buy: oa.buy, price_bps: oa.price_bps, remaining: oa.remaining };
        let vb = clob::OrderView { side: ob.side, buy: ob.buy, price_bps: ob.price_bps, remaining: ob.remaining };
        let legs = clob::legs(kind, &va, &vb, size).map_err(|_| error!(CanaryError::NoMatch))?;
        // Destinations belong to the order owners and hold the right mints.
        let side_mint = |s: u8| if s == 0 { pool.yes_mint } else { pool.no_mint };
        require!(a.a_collateral.owner == oa.owner && a.a_collateral.mint == pool.collateral_mint, CanaryError::WrongAccount);
        require!(a.b_collateral.owner == ob.owner && a.b_collateral.mint == pool.collateral_mint, CanaryError::WrongAccount);
        require!(a.a_tokens.owner == oa.owner && a.a_tokens.mint == side_mint(oa.side), CanaryError::WrongAccount);
        require!(a.b_tokens.owner == ob.owner && a.b_tokens.mint == side_mint(ob.side), CanaryError::WrongAccount);
        require!(a.escrow_a.key() == oa.escrow && a.escrow_b.key() == ob.escrow, CanaryError::WrongAccount);

        let na = oa.nonce.to_le_bytes();
        let nb = ob.nonce.to_le_bytes();
        let sa: &[&[u8]] = &[b"order", oa.pool.as_ref(), oa.owner.as_ref(), &na, &[oa.bump]];
        let sb: &[&[u8]] = &[b"order", ob.pool.as_ref(), ob.owner.as_ref(), &nb, &[ob.bump]];
        let ps = pool.seeds();
        let ps: &[&[u8]] = &ps.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        let tp = a.token_program.key();
        let (ea, eb) = (a.escrow_a.to_account_info(), a.escrow_b.to_account_info());
        let (oai, obi) = (a.order_a.to_account_info(), a.order_b.to_account_info());
        match kind {
            clob::MATCH_DIRECT => {
                xfer(tp, ea.clone(), a.b_collateral.to_account_info(), oai.clone(), sa, legs.b_collateral)?;
                xfer(tp, ea, a.a_collateral.to_account_info(), oai, sa, legs.a_refund)?;
                xfer(tp, eb, a.a_tokens.to_account_info(), obi, sb, size)?;
            }
            clob::MATCH_MINT => {
                xfer(tp, ea.clone(), a.vault.to_account_info(), oai.clone(), sa, legs.a_collateral - legs.a_refund)?;
                xfer(tp, ea, a.a_collateral.to_account_info(), oai, sa, legs.a_refund)?;
                xfer(tp, eb, a.vault.to_account_info(), obi, sb, legs.b_collateral)?;
                for (mint, to) in [(a.yes_mint.to_account_info(), a.a_tokens.to_account_info()), (a.no_mint.to_account_info(), a.b_tokens.to_account_info())] {
                    token::mint_to(CpiContext::new_with_signer(tp, MintTo { mint, to, authority: a.pool.to_account_info() }, &[ps]), size)?;
                }
            }
            _ => {
                token::burn(CpiContext::new_with_signer(tp, Burn { mint: a.yes_mint.to_account_info(), from: ea, authority: oai }, &[sa]), size)?;
                token::burn(CpiContext::new_with_signer(tp, Burn { mint: a.no_mint.to_account_info(), from: eb, authority: obi }, &[sb]), size)?;
                xfer(tp, a.vault.to_account_info(), a.a_collateral.to_account_info(), a.pool.to_account_info(), ps, legs.a_collateral + legs.a_refund)?;
                xfer(tp, a.vault.to_account_info(), a.b_collateral.to_account_info(), a.pool.to_account_info(), ps, legs.b_collateral)?;
            }
        }
        if legs.pool_sets > 0 {
            let d = if kind == clob::MATCH_MINT { legs.pool_sets as i64 } else { -(legs.pool_sets as i64) };
            add_sets(&mut ctx.accounts.pool, d)?;
        }
        ctx.accounts.order_a.remaining -= size;
        ctx.accounts.order_b.remaining -= size;
        emit!(CanaryOrdersMatched { pool: ctx.accounts.pool.key(), order_a: ctx.accounts.order_a.key(), order_b: ctx.accounts.order_b.key(), kind, size });
        Ok(())
    }

    // ----- Optimistic resolution -----

    /// The window's oracle record is still missing an hour after it ended:
    /// propose an outcome (1 YES, 2 NO, 3 Void) with a bond.
    pub fn propose_outcome(ctx: Context<ProposeOutcome>, outcome: u8, bond: u64) -> Result<()> {
        require!((1..=3).contains(&outcome) && bond >= MIN_RESOLUTION_BOND, CanaryError::InvalidAmount);
        let now = Clock::get()?.unix_timestamp;
        let p = &ctx.accounts.pool;
        require!(p.status != STATUS_SETTLED, CanaryError::AlreadySettled);
        let finalized = {
            let f = ctx.accounts.feed.load()?;
            f.window_result(p.window_index as usize, p.window_start, p.window_end).map(|r| r.1).unwrap_or(false)
        };
        require!(may_propose(now, p.window_end, finalized), CanaryError::NotMissing);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer { from: ctx.accounts.proposer_collateral.to_account_info(), to: ctx.accounts.bond_vault.to_account_info(), authority: ctx.accounts.proposer.to_account_info() },
            ),
            bond,
        )?;
        let r = &mut ctx.accounts.resolution;
        r.pool = p.key();
        r.proposer = ctx.accounts.proposer.key();
        r.outcome = outcome;
        r.bond = bond;
        r.proposed_ts = now;
        r.state = RES_PROPOSED;
        r.bump = ctx.bumps.resolution;
        emit!(OutcomeProposed { pool: r.pool, proposer: r.proposer, outcome, bond });
        Ok(())
    }

    /// Within the dispute window, match the bond to send the question to
    /// the keeper registry's stake-weighted vote.
    pub fn dispute_outcome(ctx: Context<DisputeOutcome>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let r = &ctx.accounts.resolution;
        require!(may_dispute(r.state, now, r.proposed_ts), CanaryError::NotDisputable);
        let bond = r.bond;
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer { from: ctx.accounts.disputer_collateral.to_account_info(), to: ctx.accounts.bond_vault.to_account_info(), authority: ctx.accounts.disputer.to_account_info() },
            ),
            bond,
        )?;
        let r = &mut ctx.accounts.resolution;
        r.disputer = ctx.accounts.disputer.key();
        r.state = RES_DISPUTED;
        emit!(OutcomeDisputed { pool: r.pool, disputer: r.disputer, bond });
        Ok(())
    }

    /// Undisputed after the window: settle with the proposal, return the bond.
    pub fn finalize_outcome(ctx: Context<FinalizeOutcome>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let r = &ctx.accounts.resolution;
        require!(may_finalize(r.state, now, r.proposed_ts), CanaryError::NotFinalizable);
        require!(ctx.accounts.pool.status != STATUS_SETTLED, CanaryError::AlreadySettled);
        require_keys_eq!(ctx.accounts.to_collateral.owner, r.proposer, CanaryError::WrongAccount);
        pay_bond(&ctx.accounts.resolution, &ctx.accounts.bond_vault, &ctx.accounts.to_collateral, &ctx.accounts.token_program, ctx.accounts.bond_vault.amount)?;
        let outcome = ctx.accounts.resolution.outcome;
        settle_with(&mut ctx.accounts.pool, outcome, VIA_PROPOSAL);
        ctx.accounts.resolution.state = RES_DONE;
        emit!(PoolSettled { pool: ctx.accounts.pool.key(), outcome, max_dev_bps: 0, max_gap_secs: 0 });
        Ok(())
    }

    /// Signed by the keeper registry after its stake vote on a disputed
    /// proposal: settle with the voted outcome; both bonds go to the side
    /// the vote agreed with (the disputer if the vote differs from the
    /// proposal).
    pub fn resolve_by_vote(ctx: Context<ResolveByVote>, outcome: u8) -> Result<()> {
        let (registry, _) = Pubkey::find_program_address(&[b"registry"], &KEEPER_REGISTRY_ID);
        require_keys_eq!(ctx.accounts.registry.key(), registry, CanaryError::NotRegistry);
        require!((1..=3).contains(&outcome), CanaryError::InvalidAmount);
        let r = &ctx.accounts.resolution;
        require!(r.state == RES_DISPUTED, CanaryError::NotDisputable);
        let winner = if outcome == r.outcome { r.proposer } else { r.disputer };
        require_keys_eq!(ctx.accounts.to_collateral.owner, winner, CanaryError::WrongAccount);
        pay_bond(&ctx.accounts.resolution, &ctx.accounts.bond_vault, &ctx.accounts.to_collateral, &ctx.accounts.token_program, ctx.accounts.bond_vault.amount)?;
        if ctx.accounts.pool.status != STATUS_SETTLED {
            settle_with(&mut ctx.accounts.pool, outcome, VIA_VOTE);
            emit!(PoolSettled { pool: ctx.accounts.pool.key(), outcome, max_dev_bps: 0, max_gap_secs: 0 });
        }
        ctx.accounts.resolution.state = RES_DONE;
        Ok(())
    }

    /// The oracle record arrived and the pool settled normally while a
    /// proposal was open: return each bond to its owner.
    pub fn reclaim_bond(ctx: Context<ReclaimBond>) -> Result<()> {
        let r = &ctx.accounts.resolution;
        require!(ctx.accounts.pool.status == STATUS_SETTLED && ctx.accounts.pool.settled_via == VIA_ORACLE, CanaryError::NotSettled);
        require!(r.state == RES_PROPOSED || r.state == RES_DISPUTED, CanaryError::NotDisputable);
        let owner = ctx.accounts.to_collateral.owner;
        let mine = if owner == r.proposer && !r.proposer_reclaimed {
            0
        } else if r.state == RES_DISPUTED && owner == r.disputer && !r.disputer_reclaimed {
            1
        } else {
            return err!(CanaryError::WrongAccount);
        };
        pay_bond(&ctx.accounts.resolution, &ctx.accounts.bond_vault, &ctx.accounts.to_collateral, &ctx.accounts.token_program, r.bond)?;
        let r = &mut ctx.accounts.resolution;
        if mine == 0 {
            r.proposer_reclaimed = true;
        } else {
            r.disputer_reclaimed = true;
        }
        Ok(())
    }
}

fn xfer<'a>(tp: Pubkey, from: AccountInfo<'a>, to: AccountInfo<'a>, auth: AccountInfo<'a>, seeds: &[&[u8]], amt: u64) -> Result<()> {
    if amt == 0 {
        return Ok(());
    }
    token::transfer(CpiContext::new_with_signer(tp, Transfer { from, to, authority: auth }, &[seeds]), amt)
}

fn add_sets(p: &mut Pool, units: i64) -> Result<()> {
    let mut bk = backend::load(p)?;
    let d = book::units_fp(units.unsigned_abs()).map_err(math_err)?;
    bk.sets = if units >= 0 { bk.sets.add(d) } else { bk.sets.sub(d) }.map_err(math_err)?;
    backend::store(p, &bk)
}

fn settle_with(p: &mut Pool, outcome: u8, via: u8) {
    p.status = STATUS_SETTLED;
    p.outcome = outcome;
    p.settled_max_dev_bps = 0;
    p.settled_via = via;
}

fn pay_bond<'info>(
    r: &Account<'info, Resolution>,
    vault: &Account<'info, TokenAccount>,
    to: &Account<'info, TokenAccount>,
    tp: &Program<'info, Token>,
    amount: u64,
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let seeds: &[&[u8]] = &[b"resolution", r.pool.as_ref(), &[r.bump]];
    token::transfer(
        CpiContext::new_with_signer(tp.key(), Transfer { from: vault.to_account_info(), to: to.to_account_info(), authority: r.to_account_info() }, &[seeds]),
        amount,
    )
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
    /// VIA_ORACLE, VIA_PROPOSAL or VIA_VOTE.
    pub settled_via: u8,
    /// Nested merges: collateral this (loose) pool paid ahead, and NO tokens
    /// this (strict) pool's holders burned, with what it has since paid out.
    pub nest_in: u64,
    pub nest_out: u64,
    pub nest_out_paid: u64,
    pub nests_open: u16,
}

#[account]
#[derive(InitSpace)]
pub struct Nest {
    pub strict: Pubkey,
    pub loose: Pubkey,
    pub amount: u64,
    pub settled: bool,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct CanaryOrder {
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub nonce: u64,
    pub side: u8,
    pub buy: bool,
    pub price_bps: u16,
    pub remaining: u64,
    pub escrow: Pubkey,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Resolution {
    pub pool: Pubkey,
    pub proposer: Pubkey,
    pub outcome: u8,
    pub bond: u64,
    pub proposed_ts: i64,
    pub disputer: Pubkey,
    pub state: u8,
    pub proposer_reclaimed: bool,
    pub disputer_reclaimed: bool,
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

#[derive(Accounts)]
pub struct DesertFreeze<'info> {
    #[account(mut)]
    pub pool: Box<Account<'info, Pool>>,
    /// CHECK: the perp engine's Exchange; owner, discriminator and flag are
    /// checked in the handler.
    pub exchange: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct MergeNested<'info> {
    #[account(mut, constraint = strict.no_mint == strict_no_mint.key())]
    pub strict: Box<Account<'info, Pool>>,
    #[account(mut, constraint = loose.vault == loose_vault.key(), constraint = loose.yes_mint == loose_yes_mint.key(), constraint = loose.collateral_mint == strict.collateral_mint)]
    pub loose: Box<Account<'info, Pool>>,
    #[account(mut)]
    pub loose_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub strict_no_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub loose_yes_mint: Box<Account<'info, Mint>>,
    #[account(init_if_needed, payer = trader, space = 8 + Nest::INIT_SPACE, seeds = [b"nest", strict.key().as_ref(), loose.key().as_ref()], bump)]
    pub nest: Box<Account<'info, Nest>>,
    #[account(mut, token::mint = loose.collateral_mint)]
    pub trader_collateral: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = strict_no_mint, token::authority = trader)]
    pub trader_strict_no: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = loose_yes_mint, token::authority = trader)]
    pub trader_loose_yes: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub trader: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SettleNest<'info> {
    #[account(mut, constraint = strict.vault == strict_vault.key())]
    pub strict: Box<Account<'info, Pool>>,
    #[account(mut, constraint = loose.vault == loose_vault.key())]
    pub loose: Box<Account<'info, Pool>>,
    #[account(mut)]
    pub strict_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub loose_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"nest", strict.key().as_ref(), loose.key().as_ref()], bump = nest.bump)]
    pub nest: Box<Account<'info, Nest>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct PlaceCanaryOrder<'info> {
    pub pool: Box<Account<'info, Pool>>,
    #[account(init, payer = owner, space = 8 + CanaryOrder::INIT_SPACE, seeds = [b"order", pool.key().as_ref(), owner.key().as_ref(), &nonce.to_le_bytes()], bump)]
    pub order: Box<Account<'info, CanaryOrder>>,
    #[account(init, payer = owner, seeds = [b"escrow", order.key().as_ref()], bump, token::mint = escrow_mint, token::authority = order)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    pub escrow_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = escrow_mint, token::authority = owner)]
    pub owner_source: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CancelCanaryOrder<'info> {
    #[account(mut, has_one = owner, has_one = escrow, close = owner)]
    pub order: Box<Account<'info, CanaryOrder>>,
    #[account(mut)]
    pub escrow: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = escrow.mint, token::authority = owner)]
    pub owner_dest: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct MatchCanaryOrders<'info> {
    #[account(mut, has_one = vault, has_one = yes_mint, has_one = no_mint)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub yes_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub no_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub order_a: Box<Account<'info, CanaryOrder>>,
    #[account(mut)]
    pub escrow_a: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub order_b: Box<Account<'info, CanaryOrder>>,
    #[account(mut)]
    pub escrow_b: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub a_collateral: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub a_tokens: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub b_collateral: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub b_tokens: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ProposeOutcome<'info> {
    #[account(has_one = feed, has_one = collateral_mint)]
    pub pool: Box<Account<'info, Pool>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = proposer, space = 8 + Resolution::INIT_SPACE, seeds = [b"resolution", pool.key().as_ref()], bump)]
    pub resolution: Box<Account<'info, Resolution>>,
    #[account(init, payer = proposer, seeds = [b"rbond", pool.key().as_ref()], bump, token::mint = collateral_mint, token::authority = resolution)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = collateral_mint, token::authority = proposer)]
    pub proposer_collateral: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub proposer: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct DisputeOutcome<'info> {
    #[account(mut, has_one = pool)]
    pub resolution: Box<Account<'info, Resolution>>,
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, seeds = [b"rbond", pool.key().as_ref()], bump)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = pool.collateral_mint, token::authority = disputer)]
    pub disputer_collateral: Box<Account<'info, TokenAccount>>,
    pub disputer: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct FinalizeOutcome<'info> {
    #[account(mut)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, has_one = pool)]
    pub resolution: Box<Account<'info, Resolution>>,
    #[account(mut, seeds = [b"rbond", pool.key().as_ref()], bump)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = pool.collateral_mint)]
    pub to_collateral: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ResolveByVote<'info> {
    #[account(mut)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, has_one = pool)]
    pub resolution: Box<Account<'info, Resolution>>,
    #[account(mut, seeds = [b"rbond", pool.key().as_ref()], bump)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = pool.collateral_mint)]
    pub to_collateral: Box<Account<'info, TokenAccount>>,
    /// The keeper registry's registry PDA, signing through CPI.
    pub registry: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ReclaimBond<'info> {
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, has_one = pool)]
    pub resolution: Box<Account<'info, Resolution>>,
    #[account(mut, seeds = [b"rbond", pool.key().as_ref()], bump)]
    pub bond_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = pool.collateral_mint)]
    pub to_collateral: Box<Account<'info, TokenAccount>>,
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

#[event]
pub struct SetsChanged {
    pub pool: Pubkey,
    /// Positive for split, negative for merge.
    pub amount: i64,
}

#[event]
pub struct NestedMerged {
    pub strict: Pubkey,
    pub loose: Pubkey,
    pub amount: u64,
}

#[event]
pub struct NestSettled {
    pub strict: Pubkey,
    pub loose: Pubkey,
    pub paid: u64,
}

#[event]
pub struct CanaryOrderPlaced {
    pub order: Pubkey,
    pub pool: Pubkey,
    pub owner: Pubkey,
    pub side: u8,
    pub buy: bool,
    pub price_bps: u16,
    pub size: u64,
}

#[event]
pub struct CanaryOrderCancelled {
    pub order: Pubkey,
    pub returned: u64,
}

#[event]
pub struct CanaryOrdersMatched {
    pub pool: Pubkey,
    pub order_a: Pubkey,
    pub order_b: Pubkey,
    pub kind: u8,
    pub size: u64,
}

#[event]
pub struct OutcomeProposed {
    pub pool: Pubkey,
    pub proposer: Pubkey,
    pub outcome: u8,
    pub bond: u64,
}

#[event]
pub struct OutcomeDisputed {
    pub pool: Pubkey,
    pub disputer: Pubkey,
    pub bond: u64,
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
    #[msg("The perp exchange is not in Desert Mode")]
    NotDesert,
    #[msg("Nested merges still open; settle them first")]
    NestOpen,
    #[msg("Orders do not match")]
    NoMatch,
    #[msg("Account does not belong to the order owner or has the wrong mint")]
    WrongAccount,
    #[msg("The window's oracle record is not missing")]
    NotMissing,
    #[msg("Not disputable now")]
    NotDisputable,
    #[msg("Not finalizable yet")]
    NotFinalizable,
    #[msg("Signer is not the keeper registry")]
    NotRegistry,
}
