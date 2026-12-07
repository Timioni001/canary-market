---
title: Listing and canary tokens
summary: Bonded permissionless markets, YES and NO outcome tokens, grid nesting, the escrowed order book and optimistic resolution.
order: 10
---

# Listing and canary tokens

## Bonded permissionless markets

Anyone can list a perpetual market with `create_market_bonded`. The deployer brings its own oracle feed, risk market and canary grid, and posts a bond in collateral. The bond scales with the market's own canary odds:

```text
odds     = YES odds of the market's riskiest canary (smallest drift threshold, longest horizon), read from its risk oracle
required = base_bond + base_bond * odds_bps * bond_odds_mult_bps / 10^8
```

On devnet `base_bond` is 10,000 dUSDC and `bond_odds_mult_bps` is 100,000, so a feed the canaries give 0% odds needs 10,000 and one they give 50% odds needs 60,000. The risk oracle must be fresh (under 9,000 slots, about an hour). A missing canary grid counts as 100% odds.

A bonded market is safer for everyone else by construction:

- **Isolated margin.** An account trading a bonded market holds nothing else, and an account holding other markets cannot trade it. A liquidator follows the same rule. A failure stays inside the market.
- **Its own open interest cap** (`max_oi_notional`), on top of the risk controller's live limits.
- **Re-priced bond.** Anyone can call `check_bond` at any time. If the canary odds have risen past what the bond covers, the market becomes reduce-only until the deployer calls `top_up_bond` and the check passes again.
- **Slashable.** The bond sits in a vault owned by the market. Keepers can propose a slash in the keeper registry; staked keepers vote, and a majority of all stake moves the slashed amount into the insurance fund (`execute_slash`, which signs `slash_market_bond` with the registry PDA).

## Outcome tokens

Every canary pool mints a YES and a NO SPL token. One unit of collateral is always one YES plus one NO.

| Instruction | What it does |
|---|---|
| `split(amount)` | collateral in, `amount` YES and `amount` NO out |
| `merge(amount)` | `amount` YES and `amount` NO in, collateral out |
| `redeem(side, amount)` | after settlement: a winning token pays 1, a losing token 0, a void pool pays 0.5 each |

The pm-AMM pool keeps quoting both sides, and its accounting counts complete sets, so split and merge never change its prices.

## Nesting across the grid

Canaries on the same feed and window but with different thresholds are linked. A drift past 10% is also a drift past 5%, so

```text
YES(strict) implies YES(loose)      strict = the higher threshold
NO(strict) + YES(loose) pays at least 1 in every outcome
```

`merge_nested(amount)` burns `amount` of NO on the strict pool and `amount` of YES on the loose pool and pays `amount` collateral at once, from the loose pool. After both pools settle, anyone calls `settle_nest`, and the strict pool pays the loose pool what its NO side now needs:

| Loose pool outcome | Strict pool owes |
|---|---|
| YES | 0 |
| NO | `amount` |
| Void | `amount / 2` |

This keeps the grid's odds monotonic: if 10% drift ever priced above 5% drift, the nested merge would be free money, so arbitrage pushes the odds back in line. LP claims wait until every nest on the pool is settled.

## Escrowed order book

Next to the AMM, each pool has a limit order book. Every order is a PDA that escrows what it may spend at placement: collateral for a buy (`size * price / 10,000`), tokens for a sell. A match moves escrowed balances only, so it cannot fail because someone moved funds in between. Anyone can match two orders:

| Match | Orders | Condition | Result |
|---|---|---|---|
| Direct | buy and sell of the same side | buy price at or above sell price | tokens to the buyer at the sell price; the price improvement is refunded |
| Mint | buy YES and buy NO | prices sum to at least 1 | their collateral mints a complete set: YES to one, NO to the other |
| Merge | sell YES and sell NO | prices sum to at most 1 | the tokens merge into collateral, which pays both sellers |

Sizes are multiples of 10,000 base units so every amount is exact. `cancel_canary_order` returns whatever is left in escrow.

## Optimistic resolution

Pools normally settle on the oracle aggregator's window record, with no human input. If that record is still missing an hour after the window ends (for example, every keeper was down), anyone can propose the outcome:

1. `propose_outcome(outcome, bond)` with a bond of at least 10 dUSDC.
2. Anyone can `dispute_outcome` within two hours by posting the same bond.
3. Undisputed, `finalize_outcome` settles the pool after two hours and the proposer gets the bond back.
4. Disputed, the question goes to the keeper registry. Staked keepers vote (`propose` and `vote`, weight = stake). A majority of all stake decides; after the voting period without a majority the pool settles Void. `execute_resolution` settles the pool through `resolve_by_vote`, signed by the registry PDA. Both bonds go to the proposer if the vote agrees with the proposal, otherwise to the disputer.

If the oracle record turns up before any of this finishes, the deterministic settlement wins and both bonds are returned.
