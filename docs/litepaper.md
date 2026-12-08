---
title: Litepaper
summary: Canary. A perpetuals exchange on Solana with a built-in brain called Instinct.
order: 0
---

# Canary

**Perpetual futures that price the risk of their own price feed failing.**

Version 0.1, December 2026. Devnet.

## 1. Problem

Every perp exchange trusts a single number. Liquidations, funding and margin all key off the price feed. When the feed prints a bad price (a thin venue gets pushed, one exchange prints far off the market for a few seconds, an aggregator lags), the engine acts on it instantly. Traders are liquidated at prices that never really traded. The vault absorbs the remainder. Auto-deleveraging then closes profitable traders to cover the gap.

This is not hypothetical:

- **SK Hynix perp, July 2026.** About 960 accounts and about $57M in longs were liquidated after one anomalous equity print, followed by auto-deleveraging (on-chain analysis, not confirmed by the venue).
- **POPCAT, November 2025.** About $4.9M of bad debt was left in a perp vault by one manipulated market.
- **JELLY, March 2025.** A squeeze on a thin token ended with the venue delisting the market and settling it at a price its validators chose.

Static risk limits cannot see these events coming. They are set once and stay the same whether the feed is healthy or failing.

## 2. Idea

Let a market price the risk, then let the exchange act on that price.

Canary is a perpetuals exchange with a built-in brain called **Instinct**. Every perp market has a grid of **Signals**: fully collateralized outcome contracts, priced by a pm-AMM, on whether its price feed will drift away from an independent reference. Their odds form a live **feed risk surface** and the **Canary Score**. The automatic responses are **Reflexes**. The exchange reads the surface every few seconds and tightens leverage, open-interest caps and margin before a bad price lands. Anyone holding a position can buy protection against feed failure in one tap from the same Signals.

## 3. Mechanism

**Signals.** Each market has a 3 x 3 grid of YES/NO contracts: drifts above 2%, 5% and 10% within 15 minutes, 1 hour and 4 hours. They trade on an implementation of Paradigm's published pm-AMM, whose liquidity decays with the square root of time left so LP losses stay uniform up to expiry.

**Two feeds.** The trading feed (Pyth) is the one being protected. The reference (Switchboard On-Demand) is independent. An oracle aggregator program records the drift between them on every update and keeps the running maximum drift per window on-chain.

**Reflexes (risk controller).** The surface becomes one feed risk score. Each cell is weighted by `threshold / sqrt(horizon)`, so fast large drifts count most. Thin Signals are shrunk toward a quiet-market baseline in proportion to their depth. The score is computed on the closest arbitrage-free surface, so one mispriced cell cannot move it. Live oracle signals (drift, confidence, divergence streaks) blend in, and a feed that is already 5% off is never averaged away.

The smoothed score drives four states with hysteresis:

| State | Enter | Exit | Max leverage | Mode |
|---|---|---|---|---|
| Normal | | | 20x to 15x | open |
| Elevated | 25 | 18 | 15x to 8x | open |
| Critical | 50 | 40 | 8x to 3x | open |
| Halted | 80 | 65 | 2x to 1x | reduce-only |

Limits move along a curve within each state and are rate-capped: tightening is four times faster than loosening.

**Liquidation needs both prices.** A position is liquidated only if it is unhealthy at the mark and at the independent reference, with confirmations in distinct slots. While the feeds diverge, every price the engine acts on comes from the reference.

**Protection.** A trader's loss curve under feed drift is covered by a staircase of Signals. The cheapest basket is found by a greedy solver off-chain and re-verified on-chain in O(n) with a maximum cost. The LP vault is split into senior and junior tranches. The insurance fund buys Signals automatically as the score rises, so it gains when the risk is real.

## 4. Settlement

At expiry each Signal settles deterministically from on-chain records:

1. **YES** if the recorded running maximum drift reached the threshold.
2. Otherwise **VOID** (0.50 per share) if the reference had a data gap longer than the limit.
3. Otherwise **NO**.

Settlement is permissionless and pays a keeper reward. One YES plus one NO always redeems for 1 USDC. Signals never settle on the feed they protect.

## 5. Results

The simulator replays four incident patterns with the same seeds, once with Instinct off (static 20x limits, single-feed liquidation) and once on. It runs the same `canary-math` code as the programs.

| Incident | False liquidations (off / on) | Bad debt (off / on) | Vault drawdown (off / on) |
|---|---|---|---|
| Thin-token pump into the vault | 148 / 0 | $0 / $0 | $8.54M / $95.7k |
| Single bad print | 151 / 0 | $1.70M / $0 | $25.3k / $11.9k |
| Oracle flash crash | 136 / 0 | $0 / $0 | $74.2k / $10.8k |
| 7% feed drift | 108 / 0 | $0 / $0 | $113.5k / $52.2k |

In the thin-token pump the attacker's profit falls from $8.16M to a loss of $78.7k. The Signals moved the market to Elevated before the 5% drift in three of four replays, with a median lead of five minutes. A single bad print gives no warning, and the dual-price rule is what stops those liquidations.

## 6. Why Solana

- **Speed.** Limits must move within seconds of the odds. Solana's slot times let the controller update every few seconds at negligible cost.
- **Shared state.** Signal pools, the risk market and the perp engine are accounts any program can read in the same transaction. A hedge, a Signal trade and a position change settle atomically.
- **Oracles.** Pyth and Switchboard On-Demand both publish pull feeds on Solana, which gives two independent sources without a bridge.
- **Composability.** The risk account is public. Any lending market, vault or perp exchange on Solana can read the feed risk score directly.

## 7. Business model

| Revenue | Source |
|---|---|
| Perp trading fees | Taker and maker fees on every fill, shared with the insurance fund and keepers |
| Signal fees | A spread on Signal trades and a share of pm-AMM LP fees |
| Liquidation fees | A share of the liquidation penalty |
| Risk API | Tiered access to scores, surfaces and alerts for integrators (free on-chain reads, paid hosted feeds and alerts) |

The long-term opportunity is infrastructure: **a risk oracle for every perp exchange on Solana**. Venues that do not want to run Signals themselves can consume the score.

## 8. Roadmap

1. **Devnet (now).** Six programs, keeper network, indexer, web app, replays.
2. **Hardening.** Trident fuzzing, audit, Squads multisig on upgrade and admin keys, per-market kill switch, timelocked parameters.
3. **Risk API.** Public SDK and hosted feeds. Telegram and browser alerts when odds rise on markets a user holds.
4. **Mainnet beta.** Guarded launch with low caps on SOL, BTC and ETH perps.
5. **Integrations.** The risk score in lending markets and other perp venues.

## 9. Risks

Perpetuals and outcome contracts can lose all the money put in. Signal odds can be wrong. The reference feed can fail. The programs are unaudited. See [Security](/docs/security) for the threat model and the open items before mainnet.
