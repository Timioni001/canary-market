//! # protection
//!
//! - **One-tap hedges** (`execute_hedge`): the client solves for the cheapest
//!   canary basket covering a share of the user's feed-failure loss; the
//!   program re-derives the loss curve from the user's real perp position and
//!   the pools' live prices, verifies coverage, and buys every leg atomically
//!   with per-leg and total slippage bounds.
//! - **LP vault with tranches** (`VaultKind::Tranched`): senior earns up to a
//!   target rate and is protected first; junior takes the rest of the upside
//!   and absorbs first loss. Funded by a share of trading fees. When the
//!   market's risk state rises, anyone can trigger `auto_protect`, which buys
//!   canary YES for the vault within a daily budget.
//! - **Clearing layer**: the tranched vault is the default waterfall's
//!   third and fourth lines. After liquidation and the insurance fund, the
//!   junior tranche, then the senior tranche, pays down the perp engine's
//!   bad debt (`backstop`) before auto-deleveraging may touch traders.
//! - **Desert Mode**: when the perp exchange is in Desert Mode, LPs exit
//!   with `desert_withdraw` in seniority order, with no keeper and no
//!   fresh NAV needed.
//! - **Insurance hedge** (`VaultKind::Insurance`): receives a share of fees,
//!   auto-buys canary YES the same way, and sweeps payouts into the perp
//!   engine's insurance fund, so insurance grows when feed risk materializes.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};
use canary::Pool;
use canary_math::amm::Side;
use canary_math::controller::RiskState;
use canary_math::hedge::{Offer, MAX_LEGS};
use canary_math::{Fp, MathError};
use perp_engine::{MarginAccount, PerpMarket};
use risk_controller::RiskMarket;

pub mod logic;
use logic::Tranches;

declare_id!("934xZ1NLcTbxxqAaKDcK5Z69v4Myg8wgVw5C7BN6JEse");

pub const DECIMALS: u32 = 6;
pub const MAX_HOLDINGS: usize = 16;
pub const EPOCH_SECS: i64 = 86_400;
const LEG_ACCOUNTS: usize = 6;

#[program]
pub mod protection {
    use super::*;

    pub fn init_vault(ctx: Context<InitVault>, args: InitVaultArgs) -> Result<()> {
        require!(args.kind <= 1 && args.budget_bps <= 2_000 && args.senior_target_bps <= 5_000, ProtError::InvalidConfig);
        require!(args.protect_state_min >= 1 && args.protect_state_min <= 3, ProtError::InvalidConfig);
        let v = &mut ctx.accounts.vault;
        v.kind = args.kind;
        v.admin = ctx.accounts.admin.key();
        v.risk_market = ctx.accounts.risk_market.key();
        v.collateral_mint = ctx.accounts.collateral_mint.key();
        v.vault_token = ctx.accounts.vault_token.key();
        v.perp_exchange = args.perp_exchange;
        v.senior_target_bps = args.senior_target_bps;
        v.budget_bps = args.budget_bps;
        v.protect_state_min = args.protect_state_min;
        v.nav_ts = Clock::get()?.unix_timestamp;
        v.epoch_start = v.nav_ts;
        v.bump = ctx.bumps.vault;
        Ok(())
    }

    // ----- Tranches -----

    pub fn deposit(ctx: Context<VaultFlow>, tranche: u8, amount: u64) -> Result<()> {
        let v = &ctx.accounts.vault;
        require!(v.kind == 0 && tranche <= 1 && amount > 0, ProtError::InvalidAmount);
        v.require_fresh_nav()?;
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.owner_collateral.to_account_info(),
                    to: ctx.accounts.vault_token.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            amount,
        )?;
        let amt = units(amount)?;
        let v = &mut ctx.accounts.vault;
        let lp = &mut ctx.accounts.lp;
        lp.owner = ctx.accounts.owner.key();
        lp.vault = v.key();
        let minted = if tranche == 0 {
            let s = logic::shares_for_deposit(amt, Fp(v.senior_value), Fp(v.senior_shares)).map_err(math_err)?;
            v.senior_value += amt.raw();
            v.senior_shares += s.raw();
            lp.senior_shares += s.raw();
            s
        } else {
            let s = logic::shares_for_deposit(amt, Fp(v.junior_value), Fp(v.junior_shares)).map_err(math_err)?;
            v.junior_value += amt.raw();
            v.junior_shares += s.raw();
            lp.junior_shares += s.raw();
            s
        };
        v.last_nav += amt.raw();
        emit!(TrancheFlow { vault: v.key(), owner: lp.owner, tranche, amount: amt.raw(), shares: minted.raw() });
        Ok(())
    }

    /// Paused while the market is Critical or Halted, so LPs cannot exit
    /// ahead of a loss the canaries are already pricing.
    pub fn withdraw(ctx: Context<VaultFlow>, tranche: u8, shares: i128) -> Result<()> {
        let v = &ctx.accounts.vault;
        require!(v.kind == 0 && tranche <= 1 && shares > 0, ProtError::InvalidAmount);
        require!(ctx.accounts.risk_market.risk_state() < RiskState::Critical, ProtError::WithdrawalsPaused);
        require_keys_eq!(ctx.accounts.risk_market.key(), v.risk_market, ProtError::InvalidConfig);
        v.require_fresh_nav()?;
        let lp = &ctx.accounts.lp;
        let (value, outstanding, held) = if tranche == 0 {
            (v.senior_value, v.senior_shares, lp.senior_shares)
        } else {
            (v.junior_value, v.junior_shares, lp.junior_shares)
        };
        require!(shares <= held, ProtError::InvalidAmount);
        let out = logic::value_for_shares(Fp(shares), Fp(value), Fp(outstanding)).map_err(math_err)?;
        let amount = out.to_units_down(DECIMALS).map_err(math_err)?;
        require!(amount <= ctx.accounts.vault_token.amount, ProtError::InsufficientIdle);
        let paid = units(amount)?;
        let seeds = v.seeds();
        let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.vault_token.to_account_info(),
                    to: ctx.accounts.owner_collateral.to_account_info(),
                    authority: ctx.accounts.vault.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        let v = &mut ctx.accounts.vault;
        let lp = &mut ctx.accounts.lp;
        if tranche == 0 {
            v.senior_value -= paid.raw();
            v.senior_shares -= shares;
            lp.senior_shares -= shares;
        } else {
            v.junior_value -= paid.raw();
            v.junior_shares -= shares;
            lp.junior_shares -= shares;
        }
        v.last_nav -= paid.raw();
        emit!(TrancheFlow { vault: v.key(), owner: lp.owner, tranche, amount: -paid.raw(), shares: -shares });
        Ok(())
    }

    /// Permissionless. Mark the vault: idle collateral plus canary YES
    /// holdings at pool prices (or payouts once settled), then distribute
    /// the change through the tranche waterfall. Remaining accounts:
    /// (Pool, vault YES token account) for each holding, in order.
    pub fn update_nav<'info>(ctx: Context<'info, UpdateNav<'info>>) -> Result<()> {
        let clock = Clock::get()?;
        let v = &mut ctx.accounts.vault;
        let rem = ctx.remaining_accounts;
        require!(rem.len() == 2 * v.n_holdings as usize, ProtError::HoldingsMismatch);
        let mut nav = units(ctx.accounts.vault_token.amount)?;
        for (k, pair) in rem.chunks(2).enumerate() {
            require_keys_eq!(pair[0].key(), v.holdings[k], ProtError::HoldingsMismatch);
            let pool = Account::<Pool>::try_from(&pair[0])?;
            let yes = Account::<TokenAccount>::try_from(&pair[1])?;
            require_keys_eq!(yes.mint, pool.yes_mint, ProtError::HoldingsMismatch);
            require_keys_eq!(yes.owner, v.key(), ProtError::HoldingsMismatch);
            nav = nav.add(holding_value(&pool, yes.amount, clock.unix_timestamp)?).map_err(math_err)?;
        }
        let pnl = nav.sub(Fp(v.last_nav)).map_err(math_err)?;
        let dt = clock.unix_timestamp - v.nav_ts;
        if v.kind == 0 {
            let mut t = Tranches { senior: Fp(v.senior_value), junior: Fp(v.junior_value) };
            t.apply_pnl(pnl, v.senior_target_bps, dt).map_err(math_err)?;
            v.senior_value = t.senior.raw();
            v.junior_value = t.junior.raw();
        }
        v.last_nav = nav.raw();
        v.nav_slot = clock.slot;
        v.nav_ts = clock.unix_timestamp;
        emit!(NavUpdated { vault: v.key(), nav: nav.raw(), pnl: pnl.raw(), senior: v.senior_value, junior: v.junior_value });
        Ok(())
    }

    /// Permissionless. When the market's risk state is at or above the
    /// vault's trigger, buy canary YES on a pool registered in the risk
    /// surface, within the daily budget (share of NAV).
    pub fn auto_protect(ctx: Context<AutoProtect>, shares: u64, max_cost: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let v = &ctx.accounts.vault;
        let risk = &ctx.accounts.risk_market;
        require_keys_eq!(risk.key(), v.risk_market, ProtError::InvalidConfig);
        require!(risk.state >= v.protect_state_min, ProtError::RiskTooLow);
        let pool_key = ctx.accounts.pool.key();
        require!(risk.pools.iter().flatten().any(|k| *k == pool_key), ProtError::PoolNotInSurface);
        v.require_fresh_nav()?;
        let spent = if now - v.epoch_start >= EPOCH_SECS { Fp::ZERO } else { Fp(v.epoch_spent) };
        let left = logic::budget_left(Fp(v.last_nav), v.budget_bps, spent).map_err(math_err)?;
        let cap = left.to_units_down(DECIMALS).map_err(math_err)?.min(max_cost);
        require!(cap > 0, ProtError::BudgetExhausted);

        let before = ctx.accounts.vault_token.amount;
        let seeds = v.seeds();
        let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        canary::cpi::buy(
            CpiContext::new_with_signer(
                canary::ID,
                canary::cpi::accounts::Trade {
                    pool: ctx.accounts.pool.to_account_info(),
                    vault: ctx.accounts.pool_vault.to_account_info(),
                    yes_mint: ctx.accounts.yes_mint.to_account_info(),
                    no_mint: ctx.accounts.no_mint.to_account_info(),
                    trader_collateral: ctx.accounts.vault_token.to_account_info(),
                    trader_yes: ctx.accounts.vault_yes.to_account_info(),
                    trader_no: ctx.accounts.vault_no.to_account_info(),
                    trader: ctx.accounts.vault.to_account_info(),
                    token_program: ctx.accounts.token_program.to_account_info(),
                },
                &[seeds],
            ),
            Side::Yes as u8,
            shares,
            cap,
        )?;
        ctx.accounts.vault_token.reload()?;
        let cost = before - ctx.accounts.vault_token.amount;
        let v = &mut ctx.accounts.vault;
        if now - v.epoch_start >= EPOCH_SECS {
            v.epoch_start = now;
            v.epoch_spent = 0;
        }
        v.epoch_spent += units(cost)?.raw();
        if !v.holdings[..v.n_holdings as usize].contains(&pool_key) {
            require!((v.n_holdings as usize) < MAX_HOLDINGS, ProtError::TooManyHoldings);
            let i = v.n_holdings as usize;
            v.holdings[i] = pool_key;
            v.n_holdings += 1;
        }
        // Spending converts idle collateral into YES at its price: NAV is
        // unchanged up to the AMM's spread, which the next mark recognizes.
        emit!(AutoProtected { vault: v.key(), pool: pool_key, shares, cost, state: risk.state });
        Ok(())
    }

    /// Permissionless. Redeem a settled holding into idle collateral.
    pub fn collect(ctx: Context<Collect>) -> Result<()> {
        let v = &ctx.accounts.vault;
        let pool_key = ctx.accounts.pool.key();
        let k = v.holdings[..v.n_holdings as usize].iter().position(|h| *h == pool_key).ok_or(error!(ProtError::HoldingsMismatch))?;
        let amount = ctx.accounts.vault_yes.amount;
        let before = ctx.accounts.vault_token.amount;
        let seeds = v.seeds();
        let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        if amount > 0 {
            canary::cpi::redeem(
                CpiContext::new_with_signer(
                    canary::ID,
                    canary::cpi::accounts::Trade {
                        pool: ctx.accounts.pool.to_account_info(),
                        vault: ctx.accounts.pool_vault.to_account_info(),
                        yes_mint: ctx.accounts.yes_mint.to_account_info(),
                        no_mint: ctx.accounts.no_mint.to_account_info(),
                        trader_collateral: ctx.accounts.vault_token.to_account_info(),
                        trader_yes: ctx.accounts.vault_yes.to_account_info(),
                        trader_no: ctx.accounts.vault_no.to_account_info(),
                        trader: ctx.accounts.vault.to_account_info(),
                        token_program: ctx.accounts.token_program.to_account_info(),
                    },
                    &[seeds],
                ),
                Side::Yes as u8,
                amount,
            )?;
        }
        ctx.accounts.vault_token.reload()?;
        let paid = ctx.accounts.vault_token.amount - before;
        let v = &mut ctx.accounts.vault;
        let n = v.n_holdings as usize;
        v.holdings[k] = v.holdings[n - 1];
        v.holdings[n - 1] = Pubkey::default();
        v.n_holdings -= 1;
        if v.kind == 1 {
            v.payouts_pending += paid;
        }
        emit!(ProtectionCollected { vault: v.key(), pool: pool_key, paid });
        Ok(())
    }

    /// Permissionless (insurance hedge only). Move collected canary payouts
    /// into the perp engine's insurance fund.
    pub fn sweep_to_insurance(ctx: Context<Sweep>) -> Result<()> {
        let v = &ctx.accounts.vault;
        require!(v.kind == 1 && v.payouts_pending > 0, ProtError::NothingToSweep);
        require_keys_eq!(ctx.accounts.exchange.key(), v.perp_exchange, ProtError::InvalidConfig);
        let amount = v.payouts_pending.min(ctx.accounts.vault_token.amount);
        let seeds = v.seeds();
        let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        perp_engine::cpi::fund_insurance(
            CpiContext::new_with_signer(
                perp_engine::ID,
                perp_engine::cpi::accounts::FundInsurance {
                    exchange: ctx.accounts.exchange.to_account_info(),
                    vault: ctx.accounts.perp_vault.to_account_info(),
                    funder_collateral: ctx.accounts.vault_token.to_account_info(),
                    funder: ctx.accounts.vault.to_account_info(),
                    token_program: ctx.accounts.token_program.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        let v = &mut ctx.accounts.vault;
        v.payouts_pending -= amount;
        v.last_nav = Fp(v.last_nav).sub(units(amount)?).map_err(math_err)?.raw();
        emit!(InsuranceSwept { vault: v.key(), amount });
        Ok(())
    }

    // ----- Desert Mode and the clearing waterfall -----

    /// Desert Mode exit in seniority order: senior from idle cash first,
    /// junior only from cash beyond the whole senior claim. Shares burn in
    /// proportion to what is paid, so an unpaid remainder stays claimable.
    pub fn desert_withdraw(ctx: Context<DesertWithdraw>, tranche: u8, shares: i128) -> Result<()> {
        let v = &ctx.accounts.vault;
        require!(v.kind == 0 && tranche <= 1 && shares > 0, ProtError::InvalidAmount);
        require_keys_eq!(ctx.accounts.exchange.key(), v.perp_exchange, ProtError::InvalidConfig);
        require!(ctx.accounts.exchange.desert == 1, ProtError::NotDesert);
        let lp = &ctx.accounts.lp;
        let (value, outstanding, held) = if tranche == 0 {
            (v.senior_value, v.senior_shares, lp.senior_shares)
        } else {
            (v.junior_value, v.junior_shares, lp.junior_shares)
        };
        require!(shares <= held, ProtError::InvalidAmount);
        let owed = logic::value_for_shares(Fp(shares), Fp(value), Fp(outstanding)).map_err(math_err)?.to_units_down(DECIMALS).map_err(math_err)?;
        let senior_units = Fp(v.senior_value).to_units_up(DECIMALS).map_err(math_err)?;
        let amount = logic::desert_payable(tranche == 0, owed, ctx.accounts.vault_token.amount, senior_units);
        require!(amount > 0, ProtError::InsufficientIdle);
        let burned = if amount >= owed { shares } else { shares * amount as i128 / owed as i128 };
        let seeds = v.seeds();
        let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.vault_token.to_account_info(),
                    to: ctx.accounts.owner_collateral.to_account_info(),
                    authority: ctx.accounts.vault.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        let paid = units(amount)?;
        let v = &mut ctx.accounts.vault;
        let lp = &mut ctx.accounts.lp;
        if tranche == 0 {
            v.senior_value -= paid.raw();
            v.senior_shares -= burned;
            lp.senior_shares -= burned;
        } else {
            v.junior_value -= paid.raw();
            v.junior_shares -= burned;
            lp.junior_shares -= burned;
        }
        v.last_nav -= paid.raw();
        emit!(TrancheFlow { vault: v.key(), owner: lp.owner, tranche, amount: -paid.raw(), shares: -burned });
        Ok(())
    }

    /// Permissionless. Once the perp engine's insurance fund is empty and
    /// bad debt remains, pay it down from this vault: the loss hits the
    /// junior tranche first, then the senior tranche. Auto-deleveraging
    /// waits `ADL_BACKSTOP_SLOTS` for this.
    pub fn backstop(ctx: Context<Backstop>) -> Result<()> {
        let v = &ctx.accounts.vault;
        require!(v.kind == 0, ProtError::InvalidConfig);
        require_keys_eq!(ctx.accounts.exchange.key(), v.perp_exchange, ProtError::InvalidConfig);
        let e = &ctx.accounts.exchange;
        require!(e.insurance == 0 && e.adl_deficit > 0, ProtError::NothingToBackstop);
        let deficit = Fp(e.adl_deficit).to_units_down(DECIMALS).map_err(math_err)?;
        let tranches = Fp(v.senior_value).add(Fp(v.junior_value)).map_err(math_err)?.to_units_down(DECIMALS).map_err(math_err)?;
        let amount = logic::backstop_amount(deficit, ctx.accounts.vault_token.amount, tranches);
        require!(amount > 0, ProtError::NothingToBackstop);
        let seeds = v.seeds();
        let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        perp_engine::cpi::repay_deficit(
            CpiContext::new_with_signer(
                perp_engine::ID,
                perp_engine::cpi::accounts::FundInsurance {
                    exchange: ctx.accounts.exchange.to_account_info(),
                    vault: ctx.accounts.perp_vault.to_account_info(),
                    funder_collateral: ctx.accounts.vault_token.to_account_info(),
                    funder: ctx.accounts.vault.to_account_info(),
                    token_program: ctx.accounts.token_program.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        let loss = units(amount)?;
        let v = &mut ctx.accounts.vault;
        let mut t = Tranches { senior: Fp(v.senior_value), junior: Fp(v.junior_value) };
        let junior_before = t.junior;
        t.apply_pnl(loss.neg().map_err(math_err)?, v.senior_target_bps, 0).map_err(math_err)?;
        v.senior_value = t.senior.raw();
        v.junior_value = t.junior.raw();
        v.last_nav = Fp(v.last_nav).sub(loss).map_err(math_err)?.raw();
        emit!(Backstopped {
            vault: v.key(),
            amount,
            from_junior: junior_before.sub(t.junior).map_err(math_err)?.raw(),
            senior_left: v.senior_value,
            junior_left: v.junior_value,
        });
        Ok(())
    }

    // ----- One-tap hedge -----

    /// Verify and execute a hedge for the signer's perp position. Remaining
    /// accounts, 6 per leg in ascending threshold order: pool, pool vault,
    /// YES mint, NO mint, user YES account, user NO account.
    pub fn execute_hedge<'info>(ctx: Context<'info, ExecuteHedge<'info>>, args: HedgeArgs) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let n = args.shares.len();
        require!(n > 0 && n <= MAX_LEGS && args.max_costs.len() == n, ProtError::InvalidHedge);
        require!(ctx.remaining_accounts.len() == n * LEG_ACCOUNTS, ProtError::InvalidHedge);
        require!(args.alpha_bps > 0 && args.alpha_bps <= 10_000, ProtError::InvalidHedge);
        let m = &ctx.accounts.perp_market;
        let acct = &ctx.accounts.margin;
        require_keys_eq!(acct.exchange, m.exchange, ProtError::InvalidHedge);

        // The user's real exposure in this market.
        let slot = acct.slots.iter().find(|s| s.active == 1 && s.market == m.index).ok_or(error!(ProtError::NoPosition))?;
        let mark = Fp(m.mark);
        let base = Fp(slot.base);
        require!(!base.is_zero() && mark.raw() > 0, ProtError::NoPosition);
        let notional = base.abs().and_then(|b| b.mul_up(mark)).map_err(math_err)?;
        let upnl = base.mul_down(mark).and_then(|x| x.sub(Fp(slot.quote))).map_err(math_err)?;
        let equity = Fp(acct.collateral).add(upnl).map_err(math_err)?.max(Fp::ZERO);

        // Legs: same feed, same horizon, ascending thresholds, live prices.
        let mut offers = [Offer::default(); MAX_LEGS];
        let mut drifts = [0u32; MAX_LEGS + 2];
        let mut horizon = None;
        for (k, leg) in ctx.remaining_accounts.chunks(LEG_ACCOUNTS).enumerate() {
            let pool = Account::<Pool>::try_from(&leg[0])?;
            require_keys_eq!(pool.feed, m.feed, ProtError::InvalidHedge);
            let h = pool.window_end - pool.window_start;
            require!(horizon.is_none_or(|x| x == h), ProtError::InvalidHedge);
            horizon = Some(h);
            let price = canary_logic_price(&pool, now)?;
            offers[k] = Offer { threshold_bps: pool.threshold_bps, price };
            drifts[k + 1] = pool.threshold_bps;
        }
        drifts[n + 1] = args.worst_drift_bps.max(offers[n - 1].threshold_bps + 1);
        let scen = canary_math::hedge::perp_loss_curve(notional, equity, Fp(m.mm_weight), Fp::from_bps(100), &drifts[..n + 2]).map_err(math_err)?;
        let shares_fp: Vec<Fp> = args.shares.iter().map(|s| units(*s)).collect::<Result<_>>()?;
        let plan = logic::check_hedge(&scen[..n + 2], &offers[..n], &shares_fp, Fp::from_bps(args.alpha_bps as i64), drifts[n + 1])
            .map_err(|_| error!(ProtError::InsufficientCoverage))?;

        let before = ctx.accounts.user_collateral.amount;
        for (k, leg) in ctx.remaining_accounts.chunks(LEG_ACCOUNTS).enumerate() {
            if args.shares[k] == 0 {
                continue;
            }
            canary::cpi::buy(
                CpiContext::new(
                    canary::ID,
                    canary::cpi::accounts::Trade {
                        pool: leg[0].clone(),
                        vault: leg[1].clone(),
                        yes_mint: leg[2].clone(),
                        no_mint: leg[3].clone(),
                        trader_collateral: ctx.accounts.user_collateral.to_account_info(),
                        trader_yes: leg[4].clone(),
                        trader_no: leg[5].clone(),
                        trader: ctx.accounts.user.to_account_info(),
                        token_program: ctx.accounts.token_program.to_account_info(),
                    },
                ),
                Side::Yes as u8,
                args.shares[k],
                args.max_costs[k],
            )?;
        }
        ctx.accounts.user_collateral.reload()?;
        let cost = before - ctx.accounts.user_collateral.amount;
        require!(cost <= args.max_total_cost, ProtError::Slippage);
        emit!(HedgeExecuted {
            user: ctx.accounts.user.key(),
            market: m.key(),
            legs: n as u8,
            cost,
            expected_loss: plan.expected_loss.raw(),
            worst_loss: plan.worst_loss.raw(),
            alpha_bps: args.alpha_bps,
        });
        Ok(())
    }
}

fn units(amount: u64) -> Result<Fp> {
    Fp::from_units(amount, DECIMALS).map_err(math_err)
}

fn math_err(_: MathError) -> Error {
    error!(ProtError::MathError)
}

fn canary_logic_price(pool: &Pool, now: i64) -> Result<Fp> {
    let mut b = canary::backend::load(pool)?;
    b.decay_to(now).map_err(math_err)?;
    b.price_yes().map_err(math_err)
}

/// Value of `amount` YES tokens: payout if settled, else price (rounded down).
fn holding_value(pool: &Pool, amount: u64, now: i64) -> Result<Fp> {
    if pool.status == canary::STATUS_SETTLED {
        let paid = canary::book::payout(pool.outcome()?, Side::Yes, amount).map_err(math_err)?;
        return units(paid);
    }
    let p = canary_logic_price(pool, now.min(pool.window_end))?;
    units(amount)?.mul_down(p).map_err(math_err)
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitVaultArgs {
    /// 0 tranched LP vault, 1 insurance hedge.
    pub kind: u8,
    pub senior_target_bps: u32,
    /// Daily auto-protection budget as a share of NAV.
    pub budget_bps: u32,
    /// Risk state that enables auto-protection (1 Elevated .. 3 Halted).
    pub protect_state_min: u8,
    pub perp_exchange: Pubkey,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct HedgeArgs {
    /// Share of the loss curve to cover.
    pub alpha_bps: u32,
    pub worst_drift_bps: u32,
    /// Shares per leg, in token base units.
    pub shares: Vec<u64>,
    pub max_costs: Vec<u64>,
    pub max_total_cost: u64,
}

#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub kind: u8,
    pub admin: Pubkey,
    pub risk_market: Pubkey,
    pub collateral_mint: Pubkey,
    pub vault_token: Pubkey,
    pub perp_exchange: Pubkey,
    pub senior_target_bps: u32,
    pub budget_bps: u32,
    pub protect_state_min: u8,
    pub senior_value: i128,
    pub junior_value: i128,
    pub senior_shares: i128,
    pub junior_shares: i128,
    pub last_nav: i128,
    pub nav_slot: u64,
    pub nav_ts: i64,
    pub epoch_start: i64,
    pub epoch_spent: i128,
    pub payouts_pending: u64,
    pub n_holdings: u8,
    pub holdings: [Pubkey; MAX_HOLDINGS],
    pub bump: u8,
}

impl Vault {
    pub fn seeds(&self) -> [Vec<u8>; 4] {
        [b"vault".to_vec(), self.risk_market.to_bytes().to_vec(), vec![self.kind], vec![self.bump]]
    }

    /// With canary holdings, flows need a NAV marked in this slot.
    pub fn require_fresh_nav(&self) -> Result<()> {
        if self.n_holdings > 0 {
            require!(self.nav_slot == Clock::get()?.slot, ProtError::StaleNav);
        }
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct LpPosition {
    pub owner: Pubkey,
    pub vault: Pubkey,
    pub senior_shares: i128,
    pub junior_shares: i128,
}

#[derive(Accounts)]
#[instruction(args: InitVaultArgs)]
pub struct InitVault<'info> {
    #[account(init, payer = admin, space = 8 + Vault::INIT_SPACE, seeds = [b"vault", risk_market.key().as_ref(), &[args.kind]], bump)]
    pub vault: Box<Account<'info, Vault>>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = admin, seeds = [b"vtoken", vault.key().as_ref()], bump, token::mint = collateral_mint, token::authority = vault)]
    pub vault_token: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct VaultFlow<'info> {
    #[account(mut, has_one = vault_token, has_one = risk_market)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(mut)]
    pub vault_token: Box<Account<'info, TokenAccount>>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
    #[account(init_if_needed, payer = owner, space = 8 + LpPosition::INIT_SPACE, seeds = [b"lp", vault.key().as_ref(), owner.key().as_ref()], bump)]
    pub lp: Box<Account<'info, LpPosition>>,
    #[account(mut, token::mint = vault.collateral_mint, token::authority = owner)]
    pub owner_collateral: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateNav<'info> {
    #[account(mut, has_one = vault_token)]
    pub vault: Box<Account<'info, Vault>>,
    pub vault_token: Box<Account<'info, TokenAccount>>,
}

#[derive(Accounts)]
pub struct AutoProtect<'info> {
    #[account(mut, has_one = vault_token, has_one = risk_market)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(mut)]
    pub vault_token: Box<Account<'info, TokenAccount>>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
    #[account(mut, constraint = pool.vault == pool_vault.key(), constraint = pool.yes_mint == yes_mint.key(), constraint = pool.no_mint == no_mint.key())]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut)]
    pub pool_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub yes_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub no_mint: Box<Account<'info, Mint>>,
    #[account(init_if_needed, payer = payer, seeds = [b"vyes", vault.key().as_ref(), pool.key().as_ref()], bump, token::mint = yes_mint, token::authority = vault)]
    pub vault_yes: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed, payer = payer, seeds = [b"vno", vault.key().as_ref(), pool.key().as_ref()], bump, token::mint = no_mint, token::authority = vault)]
    pub vault_no: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: address-checked canary program.
    #[account(address = canary::ID)]
    pub canary_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Collect<'info> {
    #[account(mut, has_one = vault_token)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(mut)]
    pub vault_token: Box<Account<'info, TokenAccount>>,
    #[account(mut, constraint = pool.vault == pool_vault.key(), constraint = pool.yes_mint == yes_mint.key(), constraint = pool.no_mint == no_mint.key())]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut)]
    pub pool_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub yes_mint: Box<Account<'info, Mint>>,
    #[account(mut)]
    pub no_mint: Box<Account<'info, Mint>>,
    #[account(mut, seeds = [b"vyes", vault.key().as_ref(), pool.key().as_ref()], bump)]
    pub vault_yes: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"vno", vault.key().as_ref(), pool.key().as_ref()], bump)]
    pub vault_no: Box<Account<'info, TokenAccount>>,
    /// CHECK: address-checked canary program.
    #[account(address = canary::ID)]
    pub canary_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct DesertWithdraw<'info> {
    #[account(mut, has_one = vault_token)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(mut)]
    pub vault_token: Box<Account<'info, TokenAccount>>,
    pub exchange: Box<Account<'info, perp_engine::Exchange>>,
    #[account(mut, seeds = [b"lp", vault.key().as_ref(), owner.key().as_ref()], bump, has_one = owner)]
    pub lp: Box<Account<'info, LpPosition>>,
    #[account(mut, token::mint = vault.collateral_mint)]
    pub owner_collateral: Box<Account<'info, TokenAccount>>,
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Backstop<'info> {
    #[account(mut, has_one = vault_token)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(mut)]
    pub vault_token: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub exchange: Box<Account<'info, perp_engine::Exchange>>,
    /// CHECK: validated by the perp engine (has_one = vault).
    #[account(mut)]
    pub perp_vault: UncheckedAccount<'info>,
    /// CHECK: address-checked perp engine program.
    #[account(address = perp_engine::ID)]
    pub perp_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Sweep<'info> {
    #[account(mut, has_one = vault_token)]
    pub vault: Box<Account<'info, Vault>>,
    #[account(mut)]
    pub vault_token: Box<Account<'info, TokenAccount>>,
    /// CHECK: perp engine exchange, key-checked against the vault and
    /// validated by the perp engine during the CPI.
    #[account(mut)]
    pub exchange: UncheckedAccount<'info>,
    /// CHECK: validated by the perp engine (has_one = vault).
    #[account(mut)]
    pub perp_vault: UncheckedAccount<'info>,
    /// CHECK: address-checked perp engine program.
    #[account(address = perp_engine::ID)]
    pub perp_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ExecuteHedge<'info> {
    pub perp_market: Box<Account<'info, PerpMarket>>,
    #[account(has_one = owner @ ProtError::NoPosition)]
    pub margin: Box<Account<'info, MarginAccount>>,
    /// The margin account's owner; must be the signer.
    #[account(address = user.key())]
    /// CHECK: equality-checked with the signer.
    pub owner: UncheckedAccount<'info>,
    #[account(mut, token::authority = user)]
    pub user_collateral: Box<Account<'info, TokenAccount>>,
    pub user: Signer<'info>,
    /// CHECK: address-checked canary program.
    #[account(address = canary::ID)]
    pub canary_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[event]
pub struct Backstopped {
    pub vault: Pubkey,
    pub amount: u64,
    pub from_junior: i128,
    pub senior_left: i128,
    pub junior_left: i128,
}

#[event]
pub struct TrancheFlow {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub tranche: u8,
    pub amount: i128,
    pub shares: i128,
}

#[event]
pub struct NavUpdated {
    pub vault: Pubkey,
    pub nav: i128,
    pub pnl: i128,
    pub senior: i128,
    pub junior: i128,
}

#[event]
pub struct AutoProtected {
    pub vault: Pubkey,
    pub pool: Pubkey,
    pub shares: u64,
    pub cost: u64,
    pub state: u8,
}

#[event]
pub struct ProtectionCollected {
    pub vault: Pubkey,
    pub pool: Pubkey,
    pub paid: u64,
}

#[event]
pub struct InsuranceSwept {
    pub vault: Pubkey,
    pub amount: u64,
}

#[event]
pub struct HedgeExecuted {
    pub user: Pubkey,
    pub market: Pubkey,
    pub legs: u8,
    pub cost: u64,
    pub expected_loss: i128,
    pub worst_loss: i128,
    pub alpha_bps: u32,
}

#[error_code]
pub enum ProtError {
    #[msg("Invalid configuration")]
    InvalidConfig,
    #[msg("The perp exchange is not in Desert Mode")]
    NotDesert,
    #[msg("No bad debt to backstop, or insurance still covers it")]
    NothingToBackstop,
    #[msg("Invalid amount")]
    InvalidAmount,
    #[msg("Withdrawals paused while the market is Critical or Halted")]
    WithdrawalsPaused,
    #[msg("Not enough idle collateral")]
    InsufficientIdle,
    #[msg("NAV must be updated in this slot")]
    StaleNav,
    #[msg("Holdings accounts do not match the vault")]
    HoldingsMismatch,
    #[msg("Risk state below the auto-protection trigger")]
    RiskTooLow,
    #[msg("Pool is not part of the market's risk surface")]
    PoolNotInSurface,
    #[msg("Auto-protection budget exhausted for this epoch")]
    BudgetExhausted,
    #[msg("Too many holdings")]
    TooManyHoldings,
    #[msg("Nothing to sweep")]
    NothingToSweep,
    #[msg("Invalid hedge")]
    InvalidHedge,
    #[msg("No perp position to hedge")]
    NoPosition,
    #[msg("Hedge does not cover the required share of the loss")]
    InsufficientCoverage,
    #[msg("Total cost above limit")]
    Slippage,
    #[msg("Math error")]
    MathError,
}
