//! # perp_engine
//!
//! Oracle-priced perpetual futures with the LP vault as counterparty.
//!
//! - Live limits (max leverage, OI cap, account cap, margin multiplier,
//!   reduce-only) are read from the risk controller's public `RiskMarket` on
//!   every trade.
//! - Prices come from the oracle aggregator. While the trading feed is
//!   diverging (controller Critical or worse, or deviation above 2%), fills
//!   and liquidations settle at the independent reference, liquidation
//!   requires the account to be unhealthy under both feeds, and it needs a
//!   number of confirmations in distinct slots that grows with the state.
//! - Funding is skew-based and settled lazily.
//! - Solvency: `lp_balance + insurance + trader_collateral` never exceeds the
//!   vault's token balance; every handler checks it before returning.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};
use canary_math::controller::RiskState;
use canary_math::funding::{FundingParams, FundingState};
use canary_math::margin::{LiquidationParams, Position};
use canary_math::{Fp, MathError};
use oracle_aggregator::MarketFeed;
use risk_controller::RiskMarket;

pub mod engine;
use engine::{MarketParams, PriceCtx, TradeReject};

declare_id!("9wJukMuMTPekLpkk8hEaLByJgUceY1NxWHeuBjFpmAgm");

pub const DECIMALS: u32 = 6;
/// Aggregator prices have 9 decimals; Fp has 12.
const PRICE_TO_FP: i128 = 1_000;
/// Minimum LP value relative to open notional for LP withdrawals.
const MIN_LP_COVER_BPS: i64 = 1_000;

#[program]
pub mod perp_engine {
    use super::*;

    pub fn init_market(ctx: Context<InitMarket>, args: InitMarketArgs) -> Result<()> {
        require!(args.im_bps > args.mm_bps && args.mm_bps > 0 && args.fee_bps <= 100, PerpError::InvalidConfig);
        require!(args.max_price_age_secs > 0 && args.skew_scale > 0, PerpError::InvalidConfig);
        require_keys_eq!(ctx.accounts.risk_market.feed, ctx.accounts.feed.key(), PerpError::InvalidConfig);
        let m = &mut ctx.accounts.market;
        m.admin = ctx.accounts.admin.key();
        m.feed = ctx.accounts.feed.key();
        m.risk_market = ctx.accounts.risk_market.key();
        m.collateral_mint = ctx.accounts.collateral_mint.key();
        m.vault = ctx.accounts.vault.key();
        m.hedge_authority = args.hedge_authority;
        m.im_weight = Fp::from_bps(args.im_bps as i64).raw();
        m.mm_weight = Fp::from_bps(args.mm_bps as i64).raw();
        m.fee = Fp::from_bps(args.fee_bps as i64).raw();
        m.skew_scale = Fp::from_int(args.skew_scale as i64).raw();
        m.max_price_age_secs = args.max_price_age_secs;
        m.funding_last_ts = Clock::get()?.unix_timestamp;
        m.bump = ctx.bumps.market;
        Ok(())
    }

    // ----- LP vault -----

    pub fn deposit_lp(ctx: Context<LpFlow>, amount: u64) -> Result<()> {
        require!(amount > 0, PerpError::InvalidAmount);
        let px = price_ctx(&ctx.accounts.feed, &ctx.accounts.risk_market, &ctx.accounts.market)?;
        let m = &mut ctx.accounts.market;
        let value = m.lp_value(px.settle_price()).map_err(math_err)?;
        let amt = units(amount)?;
        let shares = if m.lp_shares == 0 || value.raw() <= 0 {
            amt
        } else {
            amt.mul_down(Fp(m.lp_shares)).map_err(math_err)?.div_down(value).map_err(math_err)?
        };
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
        let m = &mut ctx.accounts.market;
        m.lp_balance = m.lp_balance.checked_add(amt.raw()).ok_or(error!(PerpError::MathOverflow))?;
        m.lp_shares = m.lp_shares.checked_add(shares.raw()).ok_or(error!(PerpError::MathOverflow))?;
        let lp = &mut ctx.accounts.lp;
        lp.owner = ctx.accounts.owner.key();
        lp.market = m.key();
        lp.shares = lp.shares.checked_add(shares.raw()).ok_or(error!(PerpError::MathOverflow))?;
        m.check_solvency(ctx.accounts.vault.amount.checked_add(amount).ok_or(error!(PerpError::MathOverflow))?)?;
        emit!(LpDeposited { market: m.key(), owner: lp.owner, amount, shares: shares.raw() });
        Ok(())
    }

    /// Withdrawals pause while the market is Critical or Halted, and must
    /// leave the vault covering at least 10% of open notional.
    pub fn withdraw_lp(ctx: Context<LpFlow>, shares: i128) -> Result<()> {
        let px = price_ctx(&ctx.accounts.feed, &ctx.accounts.risk_market, &ctx.accounts.market)?;
        require!(px.state < RiskState::Critical, PerpError::WithdrawalsPaused);
        require!(shares > 0 && shares <= ctx.accounts.lp.shares, PerpError::InvalidAmount);
        let m = &ctx.accounts.market;
        let price = px.settle_price();
        let value = m.lp_value(price).map_err(math_err)?;
        let out = value.mul_down(Fp(shares)).map_err(math_err)?.div_down(Fp(m.lp_shares)).map_err(math_err)?;
        let out = out.min(Fp(m.lp_balance));
        let amount = out.to_units_down(DECIMALS).map_err(math_err)?;
        let paid = units(amount)?;
        let remaining = value.sub(paid).map_err(math_err)?;
        let oi_notional = Fp(m.oi_long).max(Fp(m.oi_short)).mul_up(price).map_err(math_err)?;
        require!(remaining >= oi_notional.mul_up(Fp::from_bps(MIN_LP_COVER_BPS)).map_err(math_err)?, PerpError::VaultUtilization);

        let seeds = m.seeds();
        let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.owner_collateral.to_account_info(),
                    authority: ctx.accounts.market.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        let m = &mut ctx.accounts.market;
        m.lp_balance -= paid.raw();
        m.lp_shares -= shares;
        ctx.accounts.lp.shares -= shares;
        m.check_solvency(ctx.accounts.vault.amount - amount)?;
        emit!(LpWithdrawn { market: m.key(), owner: ctx.accounts.owner.key(), amount, shares });
        Ok(())
    }

    // ----- Trader collateral -----

    pub fn deposit(ctx: Context<TraderFlow>, amount: u64) -> Result<()> {
        require!(amount > 0, PerpError::InvalidAmount);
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
        let amt = units(amount)?.raw();
        let t = &mut ctx.accounts.trader;
        t.owner = ctx.accounts.owner.key();
        t.market = ctx.accounts.market.key();
        t.collateral = t.collateral.checked_add(amt).ok_or(error!(PerpError::MathOverflow))?;
        let m = &mut ctx.accounts.market;
        m.trader_collateral = m.trader_collateral.checked_add(amt).ok_or(error!(PerpError::MathOverflow))?;
        m.check_solvency(ctx.accounts.vault.amount + amount)?;
        emit!(CollateralMoved { market: m.key(), owner: t.owner, amount: amt });
        Ok(())
    }

    pub fn withdraw(ctx: Context<TraderFlow>, amount: u64) -> Result<()> {
        let px = price_ctx(&ctx.accounts.feed, &ctx.accounts.risk_market, &ctx.accounts.market)?;
        let mut m = ctx.accounts.market.params(&ctx.accounts.risk_market);
        accrue(&mut ctx.accounts.market, &px)?;
        m.cum_funding = Fp(ctx.accounts.market.cum_funding);
        let t = &ctx.accounts.trader;
        let amt = units(amount)?;
        let new_coll = Fp(t.collateral).sub(amt).map_err(math_err)?;
        require!(!new_coll.is_neg(), PerpError::InsufficientCollateral);
        // Conservative: free collateral must hold at both prices.
        for price in [px.trading, px.reference] {
            let h = engine::account_health(new_coll, &t.position(), &m, price).map_err(math_err)?;
            require!(!h.free_collateral().map_err(math_err)?.is_neg(), PerpError::InsufficientCollateral);
        }
        let seeds = ctx.accounts.market.seeds();
        let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.owner_collateral.to_account_info(),
                    authority: ctx.accounts.market.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        ctx.accounts.trader.collateral = new_coll.raw();
        let mk = &mut ctx.accounts.market;
        mk.trader_collateral -= amt.raw();
        mk.check_solvency(ctx.accounts.vault.amount - amount)?;
        emit!(CollateralMoved { market: mk.key(), owner: ctx.accounts.owner.key(), amount: -amt.raw() });
        Ok(())
    }

    // ----- Trading -----

    /// Trade signed `size` (base, raw 1e12 fixed point) with a price limit
    /// (raw 1e12): max price for buys, min price for sells.
    pub fn trade(ctx: Context<TradeCtx>, size: i128, limit_price: i128) -> Result<()> {
        let px = price_ctx(&ctx.accounts.feed, &ctx.accounts.risk_market, &ctx.accounts.market)?;
        accrue(&mut ctx.accounts.market, &px)?;
        let mut mp = ctx.accounts.market.params(&ctx.accounts.risk_market);
        mp.cum_funding = Fp(ctx.accounts.market.cum_funding);
        let t = &ctx.accounts.trader;
        let old = t.position();
        let m = &ctx.accounts.market;
        let r = engine::trade(Fp(t.collateral), &old, Fp(size), Fp(limit_price), &mp, &px, Fp(m.oi_long), Fp(m.oi_short))
            .map_err(math_err)?
            .map_err(reject_err)?;

        let m = &mut ctx.accounts.market;
        m.apply_trade(&old, &r).map_err(math_err)?;
        m.volume = m.volume.saturating_add(Fp(size).abs().map_err(math_err)?.mul_down(r.price).map_err(math_err)?.raw() as u128);
        let t = &mut ctx.accounts.trader;
        t.set_position(&r.position, r.collateral);
        t.liq_count = 0;
        m.check_solvency(ctx.accounts.vault.amount)?;
        emit!(Traded {
            market: m.key(),
            owner: t.owner,
            size,
            price: r.price.raw(),
            fee: r.fee.raw(),
            base_after: t.base,
            settled_at_reference: px.diverging(),
        });
        Ok(())
    }

    /// Permissionless. Each call in a new slot while the account is unhealthy
    /// adds a confirmation; once the market's required count is reached the
    /// liquidation executes. A healthy check resets the count.
    pub fn liquidate(ctx: Context<Liquidate>) -> Result<()> {
        let slot = Clock::get()?.slot;
        let px = price_ctx(&ctx.accounts.feed, &ctx.accounts.risk_market, &ctx.accounts.market)?;
        accrue(&mut ctx.accounts.market, &px)?;
        let mut mp = ctx.accounts.market.params(&ctx.accounts.risk_market);
        mp.cum_funding = Fp(ctx.accounts.market.cum_funding);
        let t = &mut ctx.accounts.trader;
        let pos = t.position();
        require!(!pos.base.is_zero(), PerpError::NothingToLiquidate);
        if !engine::is_liquidatable(Fp(t.collateral), &pos, &mp, &px).map_err(math_err)? {
            t.liq_count = 0;
            emit!(LiquidationCheck { market: t.market, owner: t.owner, confirmations: 0, required: px.liq_confirmations(), healthy: true });
            return Ok(());
        }
        let need = px.liq_confirmations();
        if t.liq_count < need {
            if slot > t.liq_last_slot {
                t.liq_count += 1;
                t.liq_last_slot = slot;
            }
            emit!(LiquidationCheck { market: t.market, owner: t.owner, confirmations: t.liq_count, required: need, healthy: false });
            if t.liq_count < need {
                return Ok(());
            }
        }

        let r = engine::liquidate(Fp(t.collateral), &pos, &mp, &px, &LiquidationParams::default()).map_err(math_err)?;
        let m = &mut ctx.accounts.market;
        let (reward, uncovered) = m.apply_liquidation(&pos, Fp(t.collateral), &r).map_err(math_err)?;
        t.set_position(&r.position, r.collateral);
        t.liq_count = 0;

        if reward > 0 {
            let seeds = m.seeds();
            let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    Transfer {
                        from: ctx.accounts.vault.to_account_info(),
                        to: ctx.accounts.liquidator_collateral.to_account_info(),
                        authority: m.to_account_info(),
                    },
                    &[seeds],
                ),
                reward,
            )?;
        }
        m.check_solvency(ctx.accounts.vault.amount - reward)?;
        emit!(Liquidated {
            market: m.key(),
            owner: t.owner,
            liquidator: ctx.accounts.liquidator.key(),
            fraction: r.fraction.raw(),
            price: r.price.raw(),
            reward,
            insurance_fee: r.to_insurance.raw(),
            bad_debt: r.bad_debt.raw(),
            uncovered: uncovered.raw(),
            settled_at_reference: px.diverging(),
        });
        Ok(())
    }

    /// Permissionless funding accrual.
    pub fn update_funding(ctx: Context<Crank>) -> Result<()> {
        let px = price_ctx(&ctx.accounts.feed, &ctx.accounts.risk_market, &ctx.accounts.market)?;
        accrue(&mut ctx.accounts.market, &px)
    }

    // ----- Vault hedging (protection program) -----

    /// The protection program's PDA draws LP funds to buy canary protection
    /// for the vault. Drawn funds stay on the LP's books at cost.
    pub fn hedge_draw(ctx: Context<Hedge>, amount: u64) -> Result<()> {
        let m = &ctx.accounts.market;
        let amt = units(amount)?;
        require!(amt <= Fp(m.lp_balance), PerpError::InsufficientCollateral);
        let seeds = m.seeds();
        let seeds: &[&[u8]] = &seeds.iter().map(|s| s.as_slice()).collect::<Vec<_>>();
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.hedge_collateral.to_account_info(),
                    authority: ctx.accounts.market.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        let m = &mut ctx.accounts.market;
        m.lp_balance -= amt.raw();
        m.hedge_outstanding += amt.raw();
        m.check_solvency(ctx.accounts.vault.amount - amount)?;
        emit!(HedgeFlow { market: m.key(), amount: amt.raw(), outstanding: m.hedge_outstanding });
        Ok(())
    }

    /// Return hedge proceeds (payouts or unwinds) to the LP vault.
    pub fn hedge_return(ctx: Context<Hedge>, amount: u64) -> Result<()> {
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.hedge_collateral.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.hedge_authority.to_account_info(),
                },
            ),
            amount,
        )?;
        let amt = units(amount)?.raw();
        let m = &mut ctx.accounts.market;
        m.lp_balance += amt;
        m.hedge_outstanding = (m.hedge_outstanding - amt).max(0);
        m.check_solvency(ctx.accounts.vault.amount + amount)?;
        emit!(HedgeFlow { market: m.key(), amount: -amt, outstanding: m.hedge_outstanding });
        Ok(())
    }
}

fn units(amount: u64) -> Result<Fp> {
    Fp::from_units(amount, DECIMALS).map_err(math_err)
}

fn math_err(e: MathError) -> Error {
    match e {
        MathError::Insolvent => error!(PerpError::Insolvent),
        _ => error!(PerpError::MathOverflow),
    }
}

fn reject_err(r: TradeReject) -> Error {
    match r {
        TradeReject::ReduceOnly => error!(PerpError::ReduceOnly),
        TradeReject::OiCap => error!(PerpError::OiCap),
        TradeReject::AccountCap => error!(PerpError::AccountCap),
        TradeReject::Margin => error!(PerpError::InsufficientCollateral),
        TradeReject::Slippage => error!(PerpError::Slippage),
    }
}

fn price_ctx(feed: &AccountLoader<MarketFeed>, risk: &RiskMarket, market: &PerpMarket) -> Result<PriceCtx> {
    let now = Clock::get()?.unix_timestamp;
    let f = feed.load()?;
    let h = &f.health;
    require!(h.last_ts > 0 && now - h.last_ts <= market.max_price_age_secs, PerpError::StalePrice);
    require!(h.trading > 0 && h.reference > 0, PerpError::StalePrice);
    Ok(PriceCtx {
        trading: Fp(h.trading as i128 * PRICE_TO_FP),
        reference: Fp(h.reference as i128 * PRICE_TO_FP),
        deviation_bps: h.deviation_bps,
        state: risk.risk_state(),
    })
}

fn accrue(m: &mut PerpMarket, px: &PriceCtx) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let index = px.settle_price();
    let mark = engine::skew_mark(index, Fp(m.oi_long), Fp(m.oi_short), Fp(m.skew_scale)).map_err(math_err)?;
    let mut fs = FundingState { cumulative: Fp(m.cum_funding), last_ts: m.funding_last_ts };
    fs.accrue(mark, index, now, &FundingParams::default()).map_err(math_err)?;
    m.cum_funding = fs.cumulative.raw();
    m.funding_last_ts = fs.last_ts;
    Ok(())
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitMarketArgs {
    pub market_id: [u8; 16],
    pub im_bps: u32,
    pub mm_bps: u32,
    pub fee_bps: u32,
    /// Skew (base units) at which the funding premium reaches 100%.
    pub skew_scale: u64,
    pub max_price_age_secs: i64,
    pub hedge_authority: Pubkey,
}

#[account]
#[derive(InitSpace)]
pub struct PerpMarket {
    pub admin: Pubkey,
    pub feed: Pubkey,
    pub risk_market: Pubkey,
    pub collateral_mint: Pubkey,
    pub vault: Pubkey,
    pub hedge_authority: Pubkey,
    pub market_id: [u8; 16],
    pub im_weight: i128,
    pub mm_weight: i128,
    pub fee: i128,
    pub skew_scale: i128,
    pub max_price_age_secs: i64,
    pub cum_funding: i128,
    pub funding_last_ts: i64,
    pub oi_long: i128,
    pub oi_short: i128,
    /// Sum of all positions' quote cost basis (signed).
    pub net_quote: i128,
    pub lp_balance: i128,
    pub lp_shares: i128,
    pub hedge_outstanding: i128,
    pub insurance: i128,
    pub trader_collateral: i128,
    pub bad_debt_total: i128,
    pub volume: u128,
    pub bump: u8,
}

impl PerpMarket {
    pub fn seeds(&self) -> [Vec<u8>; 3] {
        [b"market".to_vec(), self.feed.to_bytes().to_vec(), vec![self.bump]]
    }

    pub fn params(&self, r: &RiskMarket) -> MarketParams {
        let l = r.raw_limits();
        MarketParams {
            im_weight: Fp(self.im_weight),
            mm_weight: Fp(self.mm_weight),
            fee: Fp(self.fee),
            max_leverage: Fp(l.max_leverage),
            margin_mult: Fp(l.margin_mult),
            oi_cap: Fp(l.oi_cap),
            account_cap: Fp(l.account_cap),
            reduce_only: l.reduce_only,
            cum_funding: Fp(self.cum_funding),
        }
    }

    /// LP equity: balance plus hedges at cost, minus traders' net unrealized
    /// PnL at `price` (the vault holds the other side of every position).
    pub fn lp_value(&self, price: Fp) -> canary_math::MResult<Fp> {
        let net_base = Fp(self.oi_long).sub(Fp(self.oi_short))?;
        let trader_upnl = net_base.mul_down(price)?.sub(Fp(self.net_quote))?;
        Fp(self.lp_balance).add(Fp(self.hedge_outstanding))?.sub(trader_upnl)
    }

    pub fn apply_position_change(&mut self, old: &Position, new: &Position) -> canary_math::MResult<()> {
        let (mut l, mut s) = (Fp(self.oi_long), Fp(self.oi_short));
        if old.base.raw() > 0 { l = l.sub(old.base)?; } else { s = s.add(old.base)?; }
        if new.base.raw() > 0 { l = l.add(new.base)?; } else { s = s.sub(new.base)?; }
        self.oi_long = l.raw();
        self.oi_short = s.raw();
        self.net_quote = Fp(self.net_quote).sub(old.quote)?.add(new.quote)?.raw();
        Ok(())
    }

    /// Ledger update for a validated trade.
    pub fn apply_trade(&mut self, old: &Position, r: &engine::TradeResult) -> canary_math::MResult<()> {
        self.apply_position_change(old, &r.position)?;
        self.lp_balance = Fp(self.lp_balance).add(r.to_lp)?.raw();
        self.trader_collateral = Fp(self.trader_collateral).sub(r.to_lp)?.raw();
        Ok(())
    }

    /// Ledger update for a liquidation. Returns the liquidator reward in
    /// token base units (to transfer out of the vault) and the loss the
    /// insurance fund could not cover (borne by the LP vault).
    pub fn apply_liquidation(&mut self, old: &Position, old_coll: Fp, r: &engine::LiquidationResult) -> canary_math::MResult<(u64, Fp)> {
        let reward = r.to_liquidator.to_units_down(DECIMALS)?;
        let reward_dust = r.to_liquidator.sub(Fp::from_units(reward, DECIMALS)?)?;
        self.apply_position_change(old, &r.position)?;
        let mut insurance = Fp(self.insurance).add(r.to_insurance)?.add(reward_dust)?;
        let uncovered = canary_math::solvency::absorb_with_insurance(&mut insurance, r.bad_debt)?;
        self.insurance = insurance.raw();
        // LP collects the PnL the trader could pay; insurance covers the rest
        // up to its balance; anything left is a loss to the LP vault.
        self.lp_balance = Fp(self.lp_balance).add(r.to_lp)?.sub(uncovered)?.raw();
        self.bad_debt_total = self.bad_debt_total.saturating_add(uncovered.raw());
        self.trader_collateral = Fp(self.trader_collateral).sub(old_coll.sub(r.collateral)?)?.raw();
        Ok((reward, uncovered))
    }

    /// Internal claims on the vault never exceed its token balance.
    pub fn check_solvency(&self, vault_amount: u64) -> Result<()> {
        let held = units(vault_amount)?;
        let owed = Fp(self.lp_balance)
            .add(Fp(self.insurance))
            .and_then(|x| x.add(Fp(self.trader_collateral)))
            .map_err(math_err)?;
        require!(owed <= held && self.lp_balance >= 0 && self.insurance >= 0 && self.trader_collateral >= 0, PerpError::Insolvent);
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Trader {
    pub owner: Pubkey,
    pub market: Pubkey,
    pub collateral: i128,
    pub base: i128,
    pub quote: i128,
    pub last_cum_funding: i128,
    pub liq_count: u8,
    pub liq_last_slot: u64,
}

impl Trader {
    pub fn position(&self) -> Position {
        Position { market: 0, base: Fp(self.base), quote: Fp(self.quote), last_cum_funding: Fp(self.last_cum_funding) }
    }

    pub fn set_position(&mut self, p: &Position, collateral: Fp) {
        self.base = p.base.raw();
        self.quote = p.quote.raw();
        self.last_cum_funding = p.last_cum_funding.raw();
        self.collateral = collateral.raw();
    }
}

#[account]
#[derive(InitSpace)]
pub struct LpAccount {
    pub owner: Pubkey,
    pub market: Pubkey,
    pub shares: i128,
}

#[derive(Accounts)]
pub struct InitMarket<'info> {
    #[account(init, payer = admin, space = 8 + PerpMarket::INIT_SPACE, seeds = [b"market", feed.key().as_ref()], bump)]
    pub market: Box<Account<'info, PerpMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
    pub collateral_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = admin, seeds = [b"vault", market.key().as_ref()], bump, token::mint = collateral_mint, token::authority = market)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct LpFlow<'info> {
    #[account(mut, has_one = feed, has_one = risk_market, has_one = vault)]
    pub market: Box<Account<'info, PerpMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed, payer = owner, space = 8 + LpAccount::INIT_SPACE, seeds = [b"lp", market.key().as_ref(), owner.key().as_ref()], bump)]
    pub lp: Box<Account<'info, LpAccount>>,
    #[account(mut, token::mint = market.collateral_mint, token::authority = owner)]
    pub owner_collateral: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct TraderFlow<'info> {
    #[account(mut, has_one = feed, has_one = risk_market, has_one = vault)]
    pub market: Box<Account<'info, PerpMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed, payer = owner, space = 8 + Trader::INIT_SPACE, seeds = [b"trader", market.key().as_ref(), owner.key().as_ref()], bump)]
    pub trader: Box<Account<'info, Trader>>,
    #[account(mut, token::mint = market.collateral_mint, token::authority = owner)]
    pub owner_collateral: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct TradeCtx<'info> {
    #[account(mut, has_one = feed, has_one = risk_market, has_one = vault)]
    pub market: Box<Account<'info, PerpMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [b"trader", market.key().as_ref(), owner.key().as_ref()], bump, has_one = owner)]
    pub trader: Box<Account<'info, Trader>>,
    pub owner: Signer<'info>,
}

#[derive(Accounts)]
pub struct Liquidate<'info> {
    #[account(mut, has_one = feed, has_one = risk_market, has_one = vault)]
    pub market: Box<Account<'info, PerpMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, constraint = trader.market == market.key())]
    pub trader: Box<Account<'info, Trader>>,
    #[account(mut, token::mint = market.collateral_mint)]
    pub liquidator_collateral: Box<Account<'info, TokenAccount>>,
    pub liquidator: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Crank<'info> {
    #[account(mut, has_one = feed, has_one = risk_market)]
    pub market: Box<Account<'info, PerpMarket>>,
    pub feed: AccountLoader<'info, MarketFeed>,
    pub risk_market: Box<Account<'info, RiskMarket>>,
}

#[derive(Accounts)]
pub struct Hedge<'info> {
    #[account(mut, has_one = vault, has_one = hedge_authority)]
    pub market: Box<Account<'info, PerpMarket>>,
    #[account(mut)]
    pub vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = market.collateral_mint, token::authority = hedge_authority)]
    pub hedge_collateral: Box<Account<'info, TokenAccount>>,
    pub hedge_authority: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[event]
pub struct LpDeposited {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
    pub shares: i128,
}

#[event]
pub struct LpWithdrawn {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub amount: u64,
    pub shares: i128,
}

#[event]
pub struct CollateralMoved {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub amount: i128,
}

#[event]
pub struct Traded {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub size: i128,
    pub price: i128,
    pub fee: i128,
    pub base_after: i128,
    pub settled_at_reference: bool,
}

#[event]
pub struct LiquidationCheck {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub confirmations: u8,
    pub required: u8,
    pub healthy: bool,
}

#[event]
pub struct Liquidated {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub liquidator: Pubkey,
    pub fraction: i128,
    pub price: i128,
    pub reward: u64,
    pub insurance_fee: i128,
    pub bad_debt: i128,
    pub uncovered: i128,
    pub settled_at_reference: bool,
}

#[event]
pub struct HedgeFlow {
    pub market: Pubkey,
    pub amount: i128,
    pub outstanding: i128,
}

#[error_code]
pub enum PerpError {
    #[msg("Invalid configuration")]
    InvalidConfig,
    #[msg("Amount must be positive and within balance")]
    InvalidAmount,
    #[msg("Oracle price is stale")]
    StalePrice,
    #[msg("Market is reduce-only")]
    ReduceOnly,
    #[msg("Open interest cap reached")]
    OiCap,
    #[msg("Account notional cap reached")]
    AccountCap,
    #[msg("Insufficient collateral")]
    InsufficientCollateral,
    #[msg("Price outside limit")]
    Slippage,
    #[msg("No position to liquidate")]
    NothingToLiquidate,
    #[msg("LP withdrawals are paused while the market is Critical or Halted")]
    WithdrawalsPaused,
    #[msg("Withdrawal would leave the vault under-covering open interest")]
    VaultUtilization,
    #[msg("Solvency check failed")]
    Insolvent,
    #[msg("Arithmetic overflow")]
    MathOverflow,
}
