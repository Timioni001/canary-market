//! # keeper_registry
//!
//! Keepers stake collateral to register. Every keeper task runs through a
//! wrapper instruction here that CPIs into the target program (so the target
//! program validates the work) and then credits a reward, rate-limited per
//! task target so spamming a crank earns nothing extra. Rewards are paid from
//! the keeper share of protocol fees, which the perp engine sends to the
//! registry's reward vault.
//!
//! Critical tasks (`update_risk`, oracle updates, funding) can be taken on
//! duty: the duty keeper earns a bonus per task, and if the task lapses for
//! more than its deadline while they hold duty, anyone can prove the lapse
//! from on-chain state and slash part of the duty keeper's stake (half to
//! the reporter). Wrong work cannot be submitted at all: the target programs
//! reject invalid updates, settlements and liquidations.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};

pub mod logic;
use logic::TaskKind;

declare_id!("5TxNXmTgDPfpR4yWRW1VTHnfm3Xkae3C3q5nRb6TRYRy");

pub const UNSTAKE_COOLDOWN_SECS: i64 = 3 * 86_400;

#[program]
pub mod keeper_registry {
    use super::*;

    pub fn init_registry(ctx: Context<InitRegistry>, args: RegistryArgs) -> Result<()> {
        require!(args.min_stake > 0 && args.slash_bps > 0 && args.slash_bps <= 5_000, KeeperError::InvalidConfig);
        let r = &mut ctx.accounts.registry;
        r.admin = ctx.accounts.admin.key();
        r.mint = ctx.accounts.mint.key();
        r.stake_vault = ctx.accounts.stake_vault.key();
        r.reward_vault = ctx.accounts.reward_vault.key();
        r.min_stake = args.min_stake;
        r.slash_bps = args.slash_bps;
        r.rewards = args.rewards;
        r.duty_bonus = args.duty_bonus;
        r.bump = ctx.bumps.registry;
        Ok(())
    }

    pub fn register(ctx: Context<Stake>, amount: u64) -> Result<()> {
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.owner_tokens.to_account_info(),
                    to: ctx.accounts.stake_vault.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            amount,
        )?;
        let k = &mut ctx.accounts.keeper;
        k.owner = ctx.accounts.owner.key();
        k.registry = ctx.accounts.registry.key();
        k.stake = k.stake.checked_add(amount).ok_or(error!(KeeperError::Overflow))?;
        k.unstake_at = 0;
        let r = &mut ctx.accounts.registry;
        r.total_stake = r.total_stake.checked_add(amount).ok_or(error!(KeeperError::Overflow))?;
        require!(k.stake >= ctx.accounts.registry.min_stake, KeeperError::StakeTooLow);
        emit!(KeeperStaked { keeper: k.owner, stake: k.stake });
        Ok(())
    }

    pub fn request_unstake(ctx: Context<KeeperOwner>) -> Result<()> {
        let k = &mut ctx.accounts.keeper;
        require!(k.duties == 0, KeeperError::OnDuty);
        k.unstake_at = Clock::get()?.unix_timestamp + UNSTAKE_COOLDOWN_SECS;
        Ok(())
    }

    /// After the cooldown, withdraw stake (slashes during the cooldown apply).
    pub fn withdraw_stake(ctx: Context<Unstake>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let k = &ctx.accounts.keeper;
        require!(k.unstake_at > 0 && now >= k.unstake_at && k.duties == 0, KeeperError::Cooldown);
        let amount = k.stake;
        let r = &ctx.accounts.registry;
        let seeds: &[&[u8]] = &[b"registry", &[r.bump]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.stake_vault.to_account_info(),
                    to: ctx.accounts.owner_tokens.to_account_info(),
                    authority: ctx.accounts.registry.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        ctx.accounts.registry.total_stake = ctx.accounts.registry.total_stake.saturating_sub(amount);
        let k = &mut ctx.accounts.keeper;
        k.stake = 0;
        k.unstake_at = 0;
        emit!(KeeperStaked { keeper: k.owner, stake: 0 });
        Ok(())
    }

    pub fn claim_rewards(ctx: Context<Claim>) -> Result<()> {
        let k = &ctx.accounts.keeper;
        let amount = k.owed.min(ctx.accounts.reward_vault.amount);
        require!(amount > 0, KeeperError::NothingOwed);
        let r = &ctx.accounts.registry;
        let seeds: &[&[u8]] = &[b"registry", &[r.bump]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.reward_vault.to_account_info(),
                    to: ctx.accounts.owner_tokens.to_account_info(),
                    authority: ctx.accounts.registry.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        ctx.accounts.keeper.owed -= amount;
        emit!(RewardsClaimed { keeper: ctx.accounts.keeper.owner, amount });
        Ok(())
    }

    // ----- Duties and slashing -----

    /// Take duty for a critical task on `target`. Only one duty keeper per
    /// task; a lapsed duty can be taken over after slashing.
    pub fn take_duty(ctx: Context<TakeDuty>, kind: u8, target: Pubkey, max_gap_slots: u64) -> Result<()> {
        let kind = TaskKind::from_u8(kind).ok_or(error!(KeeperError::InvalidTask))?;
        require!(kind.is_critical(), KeeperError::InvalidTask);
        require!(max_gap_slots >= kind.min_interval_slots() && max_gap_slots <= 1_000, KeeperError::InvalidConfig);
        let slot = Clock::get()?.slot;
        let k = &mut ctx.accounts.keeper;
        require!(k.unstake_at == 0 && k.stake >= ctx.accounts.registry.min_stake, KeeperError::StakeTooLow);
        let t = &mut ctx.accounts.task;
        if t.target == Pubkey::default() {
            t.target = target;
            t.kind = kind as u8;
            t.last_slot = slot;
        }
        require!(t.duty == Pubkey::default(), KeeperError::DutyTaken);
        t.duty = k.key();
        t.duty_since = slot;
        t.max_gap_slots = max_gap_slots;
        k.duties += 1;
        emit!(DutyChanged { task: t.key(), keeper: k.owner, on: true });
        Ok(())
    }

    pub fn release_duty(ctx: Context<ReleaseDuty>) -> Result<()> {
        let t = &mut ctx.accounts.task;
        require_keys_eq!(t.duty, ctx.accounts.keeper.key(), KeeperError::NotOnDuty);
        let slot = Clock::get()?.slot;
        // Cannot dodge a slash by releasing an already-lapsed duty.
        require!(!logic::lapsed(t.last_slot, t.duty_since, t.max_gap_slots, slot), KeeperError::Lapsed);
        t.duty = Pubkey::default();
        ctx.accounts.keeper.duties -= 1;
        emit!(DutyChanged { task: t.key(), keeper: ctx.accounts.keeper.owner, on: false });
        Ok(())
    }

    /// Permissionless. Prove a lapse: the task has not been done for more
    /// than its deadline while the keeper held duty. Slashes `slash_bps` of
    /// the duty keeper's stake, half to the reporter, half to the reward
    /// vault, and frees the duty.
    pub fn slash_lapsed(ctx: Context<Slash>) -> Result<()> {
        let slot = Clock::get()?.slot;
        let t = &ctx.accounts.task;
        require_keys_eq!(t.duty, ctx.accounts.keeper.key(), KeeperError::NotOnDuty);
        require_keys_eq!(ctx.accounts.target.key(), t.target, KeeperError::InvalidTask);
        // Freshness comes from the target itself, so work done outside the
        // registry (a direct call) also counts and nobody is slashed for it.
        let done = target_last_slot(t.kind, ctx.accounts.target.as_ref(), slot)?.max(t.last_slot);
        require!(logic::lapsed(done, t.duty_since, t.max_gap_slots, slot), KeeperError::NotLapsed);
        let r = &ctx.accounts.registry;
        let (to_reporter, to_vault) = logic::slash_split(ctx.accounts.keeper.stake, r.slash_bps);
        let seeds: &[&[u8]] = &[b"registry", &[r.bump]];
        for (to, amt) in [(&ctx.accounts.reporter_tokens, to_reporter), (&ctx.accounts.reward_vault, to_vault)] {
            if amt > 0 {
                token::transfer(
                    CpiContext::new_with_signer(
                        ctx.accounts.token_program.key(),
                        Transfer {
                            from: ctx.accounts.stake_vault.to_account_info(),
                            to: to.to_account_info(),
                            authority: ctx.accounts.registry.to_account_info(),
                        },
                        &[seeds],
                    ),
                    amt,
                )?;
            }
        }
        ctx.accounts.registry.total_stake = ctx.accounts.registry.total_stake.saturating_sub(to_reporter + to_vault);
        let k = &mut ctx.accounts.keeper;
        k.stake -= to_reporter + to_vault;
        k.slashed += to_reporter + to_vault;
        k.duties -= 1;
        let t = &mut ctx.accounts.task;
        t.duty = Pubkey::default();
        emit!(KeeperSlashed { keeper: k.owner, task: t.key(), amount: to_reporter + to_vault, lapse_slots: slot - t.last_slot.max(t.duty_since) });
        Ok(())
    }

    /// Permissionless. Slash a reference publisher whose price sat outside
    /// the bound around the median for `strike_limit` updates in a row (the
    /// oracle aggregator counts the strikes). Same split as a lapse: half to
    /// the reporter, half to the reward vault. Then eject it from the set,
    /// signing as the registry PDA, so it cannot be slashed twice.
    pub fn slash_publisher(ctx: Context<SlashPublisher>, index: u8) -> Result<()> {
        {
            let f = ctx.accounts.market_feed.load()?;
            let p = f.publishers.get(index as usize).ok_or(error!(KeeperError::NotSlashable))?;
            require!(p.active == 1 && p.strikes >= f.strike_limit, KeeperError::NotSlashable);
            require_keys_eq!(p.keeper, ctx.accounts.keeper.key(), KeeperError::NotSlashable);
        }
        let r = &ctx.accounts.registry;
        let (to_reporter, to_vault) = logic::slash_split(ctx.accounts.keeper.stake, r.slash_bps);
        let seeds: &[&[u8]] = &[b"registry", &[r.bump]];
        for (to, amt) in [(&ctx.accounts.reporter_tokens, to_reporter), (&ctx.accounts.reward_vault, to_vault)] {
            if amt > 0 {
                token::transfer(
                    CpiContext::new_with_signer(
                        ctx.accounts.token_program.key(),
                        Transfer {
                            from: ctx.accounts.stake_vault.to_account_info(),
                            to: to.to_account_info(),
                            authority: ctx.accounts.registry.to_account_info(),
                        },
                        &[seeds],
                    ),
                    amt,
                )?;
            }
        }
        oracle_aggregator::cpi::eject_publisher(
            CpiContext::new_with_signer(
                oracle_aggregator::ID,
                oracle_aggregator::cpi::accounts::EjectPublisher {
                    market_feed: ctx.accounts.market_feed.to_account_info(),
                    registry: ctx.accounts.registry.to_account_info(),
                },
                &[seeds],
            ),
            index,
        )?;
        ctx.accounts.registry.total_stake = ctx.accounts.registry.total_stake.saturating_sub(to_reporter + to_vault);
        let k = &mut ctx.accounts.keeper;
        k.stake -= to_reporter + to_vault;
        k.slashed += to_reporter + to_vault;
        emit!(PublisherSlashed { keeper: k.owner, market_feed: ctx.accounts.market_feed.key(), amount: to_reporter + to_vault });
        Ok(())
    }

    // ----- Governance: stake-weighted votes -----

    /// A staked keeper opens a vote. `kind` 0: settle the disputed canary
    /// pool `target` (choices 1 YES, 2 NO, 3 Void). `kind` 1: slash
    /// `amount` of bonded perp market `target`'s listing bond (choices
    /// 0 no, 1 yes).
    pub fn propose(ctx: Context<Propose>, kind: u8, target: Pubkey, id: u64, amount: u64) -> Result<()> {
        require!(kind <= logic::PROPOSAL_SLASH_BOND, KeeperError::InvalidConfig);
        let k = &ctx.accounts.keeper;
        require!(k.unstake_at == 0 && k.stake >= ctx.accounts.registry.min_stake, KeeperError::StakeTooLow);
        let now = Clock::get()?.unix_timestamp;
        let p = &mut ctx.accounts.proposal;
        p.registry = ctx.accounts.registry.key();
        p.kind = kind;
        p.target = target;
        p.id = id;
        p.amount = amount;
        p.proposer = ctx.accounts.owner.key();
        p.deadline = now + logic::VOTE_SECS;
        p.bump = ctx.bumps.proposal;
        emit!(ProposalOpened { proposal: p.key(), kind, target, amount, deadline: p.deadline });
        Ok(())
    }

    /// One vote per keeper, weighted by its stake.
    pub fn vote(ctx: Context<CastVote>, choice: u8) -> Result<()> {
        let p = &ctx.accounts.proposal;
        require!(!p.executed && Clock::get()?.unix_timestamp < p.deadline, KeeperError::VoteClosed);
        let valid = if p.kind == logic::PROPOSAL_RESOLVE { (1..=3).contains(&choice) } else { choice <= 1 };
        require!(valid, KeeperError::InvalidConfig);
        let k = &ctx.accounts.keeper;
        require!(k.unstake_at == 0 && k.stake > 0, KeeperError::StakeTooLow);
        let weight = k.stake;
        let v = &mut ctx.accounts.vote_record;
        v.proposal = p.key();
        v.keeper = k.key();
        v.choice = choice;
        v.weight = weight;
        let p = &mut ctx.accounts.proposal;
        p.tally[choice as usize] = p.tally[choice as usize].checked_add(weight).ok_or(error!(KeeperError::Overflow))?;
        emit!(VoteCast { proposal: p.key(), keeper: k.owner, choice, weight });
        Ok(())
    }

    /// Execute a resolution vote: CPI the canary program with the voted
    /// outcome, signed by the registry PDA. `to_collateral` belongs to the
    /// side the vote agreed with.
    pub fn execute_resolution(ctx: Context<ExecuteResolution>) -> Result<()> {
        let p = &ctx.accounts.proposal;
        require!(p.kind == logic::PROPOSAL_RESOLVE && !p.executed, KeeperError::VoteClosed);
        require_keys_eq!(p.target, ctx.accounts.pool.key(), KeeperError::InvalidTask);
        let now = Clock::get()?.unix_timestamp;
        let outcome = logic::vote_result(p.kind, &p.tally, ctx.accounts.registry.total_stake, now >= p.deadline).ok_or(error!(KeeperError::VoteOpen))?;
        let seeds: &[&[u8]] = &[b"registry", &[ctx.accounts.registry.bump]];
        canary::cpi::resolve_by_vote(
            CpiContext::new_with_signer(
                canary::ID,
                canary::cpi::accounts::ResolveByVote {
                    pool: ctx.accounts.pool.to_account_info(),
                    resolution: ctx.accounts.resolution.to_account_info(),
                    bond_vault: ctx.accounts.bond_vault.to_account_info(),
                    to_collateral: ctx.accounts.to_collateral.to_account_info(),
                    registry: ctx.accounts.registry.to_account_info(),
                    token_program: ctx.accounts.token_program.to_account_info(),
                },
                &[seeds],
            ),
            outcome,
        )?;
        let p = &mut ctx.accounts.proposal;
        p.executed = true;
        p.result = outcome;
        emit!(ProposalExecuted { proposal: p.key(), result: outcome });
        Ok(())
    }

    /// Execute a bond-slash vote: if it passed, CPI the perp engine to move
    /// the bond into the insurance fund.
    pub fn execute_slash(ctx: Context<ExecuteSlash>) -> Result<()> {
        let p = &ctx.accounts.proposal;
        require!(p.kind == logic::PROPOSAL_SLASH_BOND && !p.executed, KeeperError::VoteClosed);
        require_keys_eq!(p.target, ctx.accounts.market.key(), KeeperError::InvalidTask);
        let now = Clock::get()?.unix_timestamp;
        let result = logic::vote_result(p.kind, &p.tally, ctx.accounts.registry.total_stake, now >= p.deadline).ok_or(error!(KeeperError::VoteOpen))?;
        if result == 1 {
            let seeds: &[&[u8]] = &[b"registry", &[ctx.accounts.registry.bump]];
            perp_engine::cpi::slash_market_bond(
                CpiContext::new_with_signer(
                    perp_engine::ID,
                    perp_engine::cpi::accounts::SlashBond {
                        exchange: ctx.accounts.exchange.to_account_info(),
                        vault: ctx.accounts.vault.to_account_info(),
                        market: ctx.accounts.market.to_account_info(),
                        bond_vault: ctx.accounts.bond_vault.to_account_info(),
                        registry: ctx.accounts.registry.to_account_info(),
                        token_program: ctx.accounts.token_program.to_account_info(),
                    },
                    &[seeds],
                ),
                p.amount,
            )?;
        }
        let p = &mut ctx.accounts.proposal;
        p.executed = true;
        p.result = result;
        emit!(ProposalExecuted { proposal: p.key(), result });
        Ok(())
    }

    // ----- Crank wrappers -----

    pub fn crank_update_feeds(ctx: Context<CrankFeeds>) -> Result<()> {
        oracle_aggregator::cpi::update_feeds(CpiContext::new(
            oracle_aggregator::ID,
            oracle_aggregator::cpi::accounts::UpdateFeeds {
                market_feed: ctx.accounts.market_feed.to_account_info(),
                price_update: ctx.accounts.price_update.to_account_info(),
                switchboard_feed: ctx.accounts.switchboard_feed.to_account_info(),
            },
        ))?;
        let target = ctx.accounts.market_feed.key();
        let keeper_key = ctx.accounts.keeper.key();
        credit(&ctx.accounts.registry, keeper_key, &mut ctx.accounts.keeper, &mut ctx.accounts.task, TaskKind::OracleUpdate, target)
    }

    /// Remaining accounts: the registered canary pools, as update_risk expects.
    pub fn crank_update_risk<'info>(ctx: Context<'info, CrankRisk<'info>>) -> Result<()> {
        risk_controller::cpi::update_risk(
            CpiContext::new(
                risk_controller::ID,
                risk_controller::cpi::accounts::UpdateRisk {
                    risk_market: ctx.accounts.risk_market.to_account_info(),
                    feed: ctx.accounts.feed.to_account_info(),
                    risk_oracle: ctx.accounts.risk_oracle.to_account_info(),
                },
            )
            .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
        )?;
        let target = ctx.accounts.risk_market.key();
        let keeper_key = ctx.accounts.keeper.key();
        credit(&ctx.accounts.registry, keeper_key, &mut ctx.accounts.keeper, &mut ctx.accounts.task, TaskKind::RiskUpdate, target)
    }

    pub fn crank_funding(ctx: Context<CrankFunding>) -> Result<()> {
        perp_engine::cpi::update_mark_funding(CpiContext::new(
            perp_engine::ID,
            perp_engine::cpi::accounts::Crank {
                exchange: ctx.accounts.exchange.to_account_info(),
                market: ctx.accounts.market.to_account_info(),
                feed: ctx.accounts.feed.to_account_info(),
                risk_market: ctx.accounts.risk_market.to_account_info(),
                book: ctx.accounts.book.to_account_info(),
            },
        ))?;
        let target = ctx.accounts.market.key();
        let keeper_key = ctx.accounts.keeper.key();
        credit(&ctx.accounts.registry, keeper_key, &mut ctx.accounts.keeper, &mut ctx.accounts.task, TaskKind::Funding, target)
    }

    /// Remaining accounts: maker margin accounts, as consume_events expects.
    pub fn crank_events<'info>(ctx: Context<'info, CrankEvents<'info>>, limit: u8) -> Result<()> {
        let before = ctx.accounts.event_queue.load()?.count;
        perp_engine::cpi::consume_events(
            CpiContext::new(
                perp_engine::ID,
                perp_engine::cpi::accounts::ConsumeEvents {
                    exchange: ctx.accounts.exchange.to_account_info(),
                    vault: ctx.accounts.vault.to_account_info(),
                    market: ctx.accounts.market.to_account_info(),
                    event_queue: ctx.accounts.event_queue.to_account_info(),
                },
            )
            .with_remaining_accounts(ctx.remaining_accounts.to_vec()),
            limit,
        )?;
        // Reward only real work: at least one event consumed.
        require!(ctx.accounts.event_queue.load()?.count < before, KeeperError::NoWork);
        let target = ctx.accounts.market.key();
        let keeper_key = ctx.accounts.keeper.key();
        credit(&ctx.accounts.registry, keeper_key, &mut ctx.accounts.keeper, &mut ctx.accounts.task, TaskKind::Events, target)
    }

    pub fn crank_settle(ctx: Context<CrankSettle>) -> Result<()> {
        canary::cpi::settle(CpiContext::new(
            canary::ID,
            canary::cpi::accounts::Settle { pool: ctx.accounts.pool.to_account_info(), feed: ctx.accounts.feed.to_account_info() },
        ))?;
        let target = ctx.accounts.pool.key();
        let keeper_key = ctx.accounts.keeper.key();
        credit(&ctx.accounts.registry, keeper_key, &mut ctx.accounts.keeper, &mut ctx.accounts.task, TaskKind::Settle, target)
    }
}

/// Last slot the target was updated, read from the target account.
fn target_last_slot(kind: u8, target: &AccountInfo, now_slot: u64) -> Result<u64> {
    match TaskKind::from_u8(kind) {
        Some(TaskKind::OracleUpdate) => {
            require_keys_eq!(*target.owner, oracle_aggregator::ID, KeeperError::InvalidTask);
            let data = target.try_borrow_data()?;
            let disc = <oracle_aggregator::MarketFeed as anchor_lang::Discriminator>::DISCRIMINATOR;
            require!(data.len() >= 8 + core::mem::size_of::<oracle_aggregator::MarketFeed>() && &data[..disc.len()] == disc, KeeperError::InvalidTask);
            // Read only the health record (the account is too large to copy).
            let off = 8 + core::mem::offset_of!(oracle_aggregator::MarketFeed, health);
            let h: oracle_aggregator::FeedHealth =
                bytemuck::pod_read_unaligned(&data[off..off + core::mem::size_of::<oracle_aggregator::FeedHealth>()]);
            let slot = h.last_slot;
            Ok(slot)
        }
        Some(TaskKind::RiskUpdate) => {
            require_keys_eq!(*target.owner, risk_controller::ID, KeeperError::InvalidTask);
            let r = risk_controller::RiskMarket::try_deserialize(&mut &target.try_borrow_data()?[..])?;
            Ok(r.last_slot)
        }
        Some(TaskKind::Funding) => {
            // Funding is tracked in seconds; convert at the nominal 400ms slot.
            require_keys_eq!(*target.owner, perp_engine::ID, KeeperError::InvalidTask);
            let m = perp_engine::PerpMarket::try_deserialize(&mut &target.try_borrow_data()?[..])?;
            let age = (Clock::get()?.unix_timestamp - m.funding_last_ts).max(0) as u64;
            Ok(now_slot.saturating_sub(age * 5 / 2))
        }
        _ => err!(KeeperError::InvalidTask),
    }
}

fn credit(registry: &Registry, keeper_key: Pubkey, keeper: &mut Keeper, task: &mut TaskState, kind: TaskKind, target: Pubkey) -> Result<()> {
    let slot = Clock::get()?.slot;
    require!(keeper.stake >= registry.min_stake && keeper.unstake_at == 0, KeeperError::StakeTooLow);
    if task.target == Pubkey::default() {
        task.target = target;
        task.kind = kind as u8;
    }
    require!(task.target == target && task.kind == kind as u8, KeeperError::InvalidTask);
    let reward = logic::reward(kind, registry.rewards[kind as usize], registry.duty_bonus, task.last_slot, slot, task.duty == keeper_key);
    task.last_slot = slot;
    task.last_keeper = keeper.owner;
    task.count += 1;
    keeper.owed = keeper.owed.saturating_add(reward);
    keeper.tasks[kind as usize] = keeper.tasks[kind as usize].saturating_add(1);
    emit!(TaskDone { keeper: keeper.owner, kind: kind as u8, target, reward, slot });
    Ok(())
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct RegistryArgs {
    pub min_stake: u64,
    pub slash_bps: u32,
    /// Reward per task kind, in token base units.
    pub rewards: [u64; logic::N_TASKS],
    pub duty_bonus: u64,
}

#[account]
#[derive(InitSpace)]
pub struct Registry {
    pub admin: Pubkey,
    pub mint: Pubkey,
    pub stake_vault: Pubkey,
    pub reward_vault: Pubkey,
    pub min_stake: u64,
    pub slash_bps: u32,
    pub rewards: [u64; logic::N_TASKS],
    pub duty_bonus: u64,
    pub bump: u8,
    /// All registered stake, the denominator of governance votes.
    pub total_stake: u64,
}

#[account]
#[derive(InitSpace)]
pub struct Keeper {
    pub owner: Pubkey,
    pub registry: Pubkey,
    pub stake: u64,
    pub owed: u64,
    pub slashed: u64,
    pub unstake_at: i64,
    pub duties: u16,
    pub tasks: [u32; logic::N_TASKS],
}

#[account]
#[derive(InitSpace)]
pub struct TaskState {
    pub target: Pubkey,
    pub kind: u8,
    pub last_slot: u64,
    pub last_keeper: Pubkey,
    pub count: u64,
    pub duty: Pubkey,
    pub duty_since: u64,
    pub max_gap_slots: u64,
}

#[derive(Accounts)]
pub struct InitRegistry<'info> {
    #[account(init, payer = admin, space = 8 + Registry::INIT_SPACE, seeds = [b"registry"], bump)]
    pub registry: Box<Account<'info, Registry>>,
    pub mint: Box<Account<'info, Mint>>,
    #[account(init, payer = admin, seeds = [b"stake", registry.key().as_ref()], bump, token::mint = mint, token::authority = registry)]
    pub stake_vault: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = admin, seeds = [b"rewards", registry.key().as_ref()], bump, token::mint = mint, token::authority = registry)]
    pub reward_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Stake<'info> {
    #[account(mut, has_one = stake_vault)]
    pub registry: Box<Account<'info, Registry>>,
    #[account(mut)]
    pub stake_vault: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed, payer = owner, space = 8 + Keeper::INIT_SPACE, seeds = [b"keeper", registry.key().as_ref(), owner.key().as_ref()], bump)]
    pub keeper: Box<Account<'info, Keeper>>,
    #[account(mut, token::mint = registry.mint, token::authority = owner)]
    pub owner_tokens: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct KeeperOwner<'info> {
    #[account(mut, has_one = owner)]
    pub keeper: Box<Account<'info, Keeper>>,
    pub owner: Signer<'info>,
}

#[derive(Accounts)]
pub struct Unstake<'info> {
    #[account(mut, has_one = stake_vault)]
    pub registry: Box<Account<'info, Registry>>,
    #[account(mut)]
    pub stake_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, has_one = owner, has_one = registry)]
    pub keeper: Box<Account<'info, Keeper>>,
    #[account(mut, token::mint = registry.mint)]
    pub owner_tokens: Box<Account<'info, TokenAccount>>,
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    #[account(has_one = reward_vault)]
    pub registry: Box<Account<'info, Registry>>,
    #[account(mut)]
    pub reward_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, has_one = owner, has_one = registry)]
    pub keeper: Box<Account<'info, Keeper>>,
    #[account(mut, token::mint = registry.mint)]
    pub owner_tokens: Box<Account<'info, TokenAccount>>,
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(kind: u8, target: Pubkey)]
pub struct TakeDuty<'info> {
    pub registry: Box<Account<'info, Registry>>,
    #[account(mut, has_one = owner, has_one = registry)]
    pub keeper: Box<Account<'info, Keeper>>,
    #[account(init_if_needed, payer = owner, space = 8 + TaskState::INIT_SPACE, seeds = [b"task", target.as_ref(), &[kind]], bump)]
    pub task: Box<Account<'info, TaskState>>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ReleaseDuty<'info> {
    #[account(mut, has_one = owner)]
    pub keeper: Box<Account<'info, Keeper>>,
    #[account(mut)]
    pub task: Box<Account<'info, TaskState>>,
    pub owner: Signer<'info>,
}

#[derive(Accounts)]
pub struct Slash<'info> {
    #[account(mut, has_one = stake_vault, has_one = reward_vault)]
    pub registry: Box<Account<'info, Registry>>,
    #[account(mut)]
    pub stake_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub reward_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, has_one = registry)]
    pub keeper: Box<Account<'info, Keeper>>,
    #[account(mut)]
    pub task: Box<Account<'info, TaskState>>,
    /// CHECK: key-checked against the task; parsed by task kind.
    pub target: UncheckedAccount<'info>,
    #[account(mut, token::mint = registry.mint)]
    pub reporter_tokens: Box<Account<'info, TokenAccount>>,
    pub reporter: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct SlashPublisher<'info> {
    #[account(mut, has_one = stake_vault, has_one = reward_vault)]
    pub registry: Box<Account<'info, Registry>>,
    #[account(mut)]
    pub stake_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub reward_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, has_one = registry)]
    pub keeper: Box<Account<'info, Keeper>>,
    #[account(mut)]
    pub market_feed: AccountLoader<'info, oracle_aggregator::MarketFeed>,
    #[account(mut, token::mint = registry.mint)]
    pub reporter_tokens: Box<Account<'info, TokenAccount>>,
    pub reporter: Signer<'info>,
    /// CHECK: address-checked.
    #[account(address = oracle_aggregator::ID)]
    pub oracle_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// Common accounts for a credited crank.
macro_rules! crank_accounts {
    ($name:ident, $kind:expr, $target:ident, { $($body:tt)* }) => {
        #[derive(Accounts)]
        pub struct $name<'info> {
            pub registry: Box<Account<'info, Registry>>,
            #[account(mut, has_one = owner, has_one = registry)]
            pub keeper: Box<Account<'info, Keeper>>,
            #[account(init_if_needed, payer = owner, space = 8 + TaskState::INIT_SPACE, seeds = [b"task", $target.key().as_ref(), &[$kind as u8]], bump)]
            pub task: Box<Account<'info, TaskState>>,
            #[account(mut)]
            pub owner: Signer<'info>,
            pub system_program: Program<'info, System>,
            $($body)*
        }
    };
}

crank_accounts!(CrankFeeds, TaskKind::OracleUpdate, market_feed, {
    /// CHECK: validated by the oracle aggregator.
    #[account(mut)]
    pub market_feed: UncheckedAccount<'info>,
    /// CHECK: validated by the oracle aggregator.
    pub price_update: UncheckedAccount<'info>,
    /// CHECK: validated by the oracle aggregator.
    pub switchboard_feed: UncheckedAccount<'info>,
    /// CHECK: address-checked.
    #[account(address = oracle_aggregator::ID)]
    pub oracle_program: UncheckedAccount<'info>,
});

crank_accounts!(CrankRisk, TaskKind::RiskUpdate, risk_market, {
    /// CHECK: validated by the risk controller.
    #[account(mut)]
    pub risk_market: UncheckedAccount<'info>,
    /// CHECK: validated by the risk controller.
    pub feed: UncheckedAccount<'info>,
    /// CHECK: validated by the risk controller (PDA of the risk market).
    #[account(mut)]
    pub risk_oracle: UncheckedAccount<'info>,
    /// CHECK: address-checked.
    #[account(address = risk_controller::ID)]
    pub risk_program: UncheckedAccount<'info>,
});

crank_accounts!(CrankFunding, TaskKind::Funding, market, {
    /// CHECK: validated by the perp engine.
    #[account(mut)]
    pub exchange: UncheckedAccount<'info>,
    /// CHECK: validated by the perp engine.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: validated by the perp engine.
    pub feed: UncheckedAccount<'info>,
    /// CHECK: validated by the perp engine.
    pub risk_market: UncheckedAccount<'info>,
    /// CHECK: validated by the perp engine.
    pub book: UncheckedAccount<'info>,
    /// CHECK: address-checked.
    #[account(address = perp_engine::ID)]
    pub perp_program: UncheckedAccount<'info>,
});

crank_accounts!(CrankEvents, TaskKind::Events, market, {
    /// CHECK: validated by the perp engine.
    #[account(mut)]
    pub exchange: UncheckedAccount<'info>,
    /// CHECK: validated by the perp engine.
    pub vault: UncheckedAccount<'info>,
    /// CHECK: validated by the perp engine.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    #[account(mut)]
    pub event_queue: AccountLoader<'info, perp_engine::book::EventQueue>,
    /// CHECK: address-checked.
    #[account(address = perp_engine::ID)]
    pub perp_program: UncheckedAccount<'info>,
});

crank_accounts!(CrankSettle, TaskKind::Settle, pool, {
    /// CHECK: validated by the canary program.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: validated by the canary program.
    pub feed: UncheckedAccount<'info>,
    /// CHECK: address-checked.
    #[account(address = canary::ID)]
    pub canary_program: UncheckedAccount<'info>,
});

#[account]
#[derive(InitSpace)]
pub struct Proposal {
    pub registry: Pubkey,
    pub kind: u8,
    pub target: Pubkey,
    pub id: u64,
    pub amount: u64,
    pub proposer: Pubkey,
    pub deadline: i64,
    /// Stake behind each choice.
    pub tally: [u64; 4],
    pub executed: bool,
    pub result: u8,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct VoteRecord {
    pub proposal: Pubkey,
    pub keeper: Pubkey,
    pub choice: u8,
    pub weight: u64,
}

#[derive(Accounts)]
#[instruction(kind: u8, target: Pubkey, id: u64)]
pub struct Propose<'info> {
    pub registry: Box<Account<'info, Registry>>,
    #[account(has_one = owner, has_one = registry)]
    pub keeper: Box<Account<'info, Keeper>>,
    #[account(init, payer = owner, space = 8 + Proposal::INIT_SPACE, seeds = [b"proposal".as_ref(), &[kind], target.as_ref(), &id.to_le_bytes()], bump)]
    pub proposal: Box<Account<'info, Proposal>>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CastVote<'info> {
    #[account(mut, has_one = registry)]
    pub proposal: Box<Account<'info, Proposal>>,
    pub registry: Box<Account<'info, Registry>>,
    #[account(has_one = owner, has_one = registry)]
    pub keeper: Box<Account<'info, Keeper>>,
    #[account(init, payer = owner, space = 8 + VoteRecord::INIT_SPACE, seeds = [b"vote", proposal.key().as_ref(), keeper.key().as_ref()], bump)]
    pub vote_record: Box<Account<'info, VoteRecord>>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ExecuteResolution<'info> {
    #[account(mut, has_one = registry)]
    pub proposal: Box<Account<'info, Proposal>>,
    pub registry: Box<Account<'info, Registry>>,
    /// CHECK: validated by the canary program.
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: validated by the canary program.
    #[account(mut)]
    pub resolution: UncheckedAccount<'info>,
    /// CHECK: validated by the canary program.
    #[account(mut)]
    pub bond_vault: UncheckedAccount<'info>,
    /// CHECK: validated by the canary program (owner is the winning side).
    #[account(mut)]
    pub to_collateral: UncheckedAccount<'info>,
    /// CHECK: address-checked.
    #[account(address = canary::ID)]
    pub canary_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ExecuteSlash<'info> {
    #[account(mut, has_one = registry)]
    pub proposal: Box<Account<'info, Proposal>>,
    pub registry: Box<Account<'info, Registry>>,
    /// CHECK: validated by the perp engine.
    #[account(mut)]
    pub exchange: UncheckedAccount<'info>,
    /// CHECK: validated by the perp engine.
    #[account(mut)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: validated by the perp engine.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: validated by the perp engine.
    #[account(mut)]
    pub bond_vault: UncheckedAccount<'info>,
    /// CHECK: address-checked.
    #[account(address = perp_engine::ID)]
    pub perp_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[event]
pub struct ProposalOpened {
    pub proposal: Pubkey,
    pub kind: u8,
    pub target: Pubkey,
    pub amount: u64,
    pub deadline: i64,
}

#[event]
pub struct VoteCast {
    pub proposal: Pubkey,
    pub keeper: Pubkey,
    pub choice: u8,
    pub weight: u64,
}

#[event]
pub struct ProposalExecuted {
    pub proposal: Pubkey,
    pub result: u8,
}

#[event]
pub struct KeeperStaked {
    pub keeper: Pubkey,
    pub stake: u64,
}

#[event]
pub struct RewardsClaimed {
    pub keeper: Pubkey,
    pub amount: u64,
}

#[event]
pub struct DutyChanged {
    pub task: Pubkey,
    pub keeper: Pubkey,
    pub on: bool,
}

#[event]
pub struct KeeperSlashed {
    pub keeper: Pubkey,
    pub task: Pubkey,
    pub amount: u64,
    pub lapse_slots: u64,
}

#[event]
pub struct PublisherSlashed {
    pub keeper: Pubkey,
    pub market_feed: Pubkey,
    pub amount: u64,
}

#[event]
pub struct TaskDone {
    pub keeper: Pubkey,
    pub kind: u8,
    pub target: Pubkey,
    pub reward: u64,
    pub slot: u64,
}

#[error_code]
pub enum KeeperError {
    #[msg("Invalid configuration")]
    InvalidConfig,
    #[msg("Vote closed or already executed")]
    VoteClosed,
    #[msg("Vote still open without a majority")]
    VoteOpen,
    #[msg("Stake below minimum or unstaking")]
    StakeTooLow,
    #[msg("Unstake cooldown not finished")]
    Cooldown,
    #[msg("Keeper holds duties")]
    OnDuty,
    #[msg("Nothing owed")]
    NothingOwed,
    #[msg("Invalid task")]
    InvalidTask,
    #[msg("Duty already taken")]
    DutyTaken,
    #[msg("Keeper is not on duty for this task")]
    NotOnDuty,
    #[msg("Task has lapsed; duty cannot be released")]
    Lapsed,
    #[msg("Task has not lapsed")]
    NotLapsed,
    #[msg("Crank did no work")]
    NoWork,
    #[msg("Overflow")]
    Overflow,
    #[msg("Publisher is not slashable")]
    NotSlashable,
}

#[cfg(test)]
mod publisher_tests {
    use super::*;

    #[test]
    fn canary_reads_the_real_desert_flag() {
        use anchor_lang::Discriminator;
        assert_eq!(canary::EXCHANGE_DESERT_OFFSET, perp_engine::DESERT_FLAG_OFFSET);
        assert_eq!(&canary::EXCHANGE_DISCRIMINATOR[..], perp_engine::Exchange::DISCRIMINATOR);
        assert_eq!(canary::PERP_ENGINE_ID, perp_engine::ID);
        assert_eq!(canary::KEEPER_REGISTRY_ID, crate::ID);
        assert_eq!(oracle_aggregator::KEEPER_REGISTRY_ID, crate::ID);
    }

    #[test]
    fn the_oracle_reads_the_real_keeper_layout() {
        let k = Keeper { owner: Pubkey::new_unique(), registry: Pubkey::new_unique(), stake: 1_234, owed: 5, slashed: 6, unstake_at: 77, duties: 1, tasks: [0; logic::N_TASKS] };
        let mut data = Vec::new();
        k.try_serialize(&mut data).unwrap();
        assert_eq!(oracle_aggregator::KEEPER_DISCRIMINATOR, *Keeper::DISCRIMINATOR);
        let got = oracle_aggregator::parse_keeper(&crate::ID, &data).unwrap();
        assert_eq!(got, oracle_aggregator::KeeperStake { owner: k.owner, stake: 1_234, unstake_at: 77 });
        assert!(oracle_aggregator::parse_keeper(&Pubkey::new_unique(), &data).is_none(), "wrong owner program");
        data[0] ^= 1;
        assert!(oracle_aggregator::parse_keeper(&crate::ID, &data).is_none(), "wrong discriminator");
    }
}
