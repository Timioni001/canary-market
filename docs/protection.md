---
title: Protection
summary: One-tap hedges, the tranched LP vault and the insurance fund's canary hedge.
order: 4
---

# Protection

Traders and liquidity providers can buy protection against a broken price feed in one tap. The product does the math: it prices your loss and buys the cheapest canary basket that covers your chosen share of it.

## Your loss curve

Your exposure to feed failure is a loss curve `L(d)`: what you lose if the trading feed drifts by `d` against you. For a leveraged perp position the app evaluates it at drifts of 2%, 5%, 7.5%, 10% and 20%.

## Canaries are nested

A canary at threshold `t_k` pays 1 USDC per share if the drift reaches `t_k`. So a drift between `t_k` and `t_{k+1}` pays every canary at or below `t_k`. To cover share `alpha` of your loss, the cumulative shares bought up to threshold `t_k` must reach:

```text
b_k = alpha * L(t_{k+1})       (with t_{n+1} = the worst scenario)
```

## The optimizer

This is a linear program with nested constraints. Its optimum is greedy: each step of the loss, `b_k - b_{k-1}`, is bought at the cheapest threshold `j <= k`. On an arbitrage-free surface prices fall with threshold, so that is simply threshold `k`. On a broken surface the optimizer uses the cheaper cell.

The solver runs off-chain in the app. On-chain, `execute_hedge` re-checks every coverage constraint in O(n) and executes atomically with a maximum total cost, so the user never pays more than the quote.

## What you see

For example:

> If this feed breaks you lose about **$4,120**. Cover 80% of it for **$96**.

Then one button. The confirm step shows a plain payout line: what you pay, when you get paid and what happens if the feed stays calm.

## The LP vault

The LP vault is the counterparty to trader flow. It has two tranches:

| Tranche | Share | Absorbs losses | Yield |
|---|---|---|---|
| Senior | 70% | last | lower, steadier |
| Junior | 30% | first | larger share of fees |

Loss waterfall: insurance fund, then junior, then senior. Withdrawals are capped so the solvency invariant always holds.

## The insurance fund hedges itself

`auto_protect` lets the insurance-hedge vault buy canary protection when the feed risk score rises, paid for from a share of trading fees. When the risk is real the fund gains on its canaries at the moment it would otherwise take losses. In the replays canaries paid the vault and insurance fund back up to $132k per incident.
