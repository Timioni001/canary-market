---
title: Instinct and Signals
summary: The Signals inside Instinct. Fully collateralized outcome contracts, priced by a pm-AMM, on whether a price feed drifts from an independent reference.
order: 2
---

# Instinct and Signals

Instinct is the brain of the exchange. It senses feed risk through **Signals**: fully collateralized YES and NO outcome contracts, priced by a pm-AMM, on whether a price feed drifts from an independent reference. Every perp market has its own grid of Signals, and their odds become the Canary Score that drives Reflexes.

## The question

Each Signal asks one question:

> Will the SOL-PERP trading feed drift more than **5%** from the independent reference price within the next **1 hour**?

A YES share pays 1 USDC if the answer is yes. A NO share pays 1 USDC if it is no. The price of YES is the market's probability that the feed breaks.

## The grid

Each market has a 3 x 3 grid of Signals. The table shows the quiet-market baseline odds for each one: the default the risk score measures against.

| YES odds in a quiet market | within 15 minutes | within 1 hour | within 4 hours |
|---|---|---|---|
| drift above 2% | 4.0% | 8.0% | 16.0% |
| drift above 5% | 1.6% | 3.2% | 6.4% |
| drift above 10% | 0.8% | 1.6% | 3.2% |

Only odds above these count toward the score.

Together the nine prices form the **feed risk surface**. Two rules hold on any fair surface:

- A bigger drift can never be more likely than a smaller one in the same window.
- A longer window can never be less likely than a shorter one at the same drift.

Anyone can call `arb_rebalance` to trade a surface that breaks these rules back into line and keep the profit.

## Two feeds

- **Trading feed (Pyth).** The price the perp market trades on. This is the feed being protected.
- **Reference (Switchboard On-Demand).** An independent aggregate. Signals always settle against it, never against the feed they protect.

The oracle aggregator program reads both on every update, records the drift between them and keeps the running maximum drift per window on-chain.

## Settlement

When a window closes, settlement is deterministic:

1. **YES** if the running maximum drift recorded during the window reached the threshold.
2. Otherwise **VOID** if the reference had a data gap longer than the limit. Every share pays 0.50.
3. Otherwise **NO**.

Settlement is permissionless. Anyone can settle an expired window and is paid a keeper reward. One YES plus one NO always redeems for 1 USDC, so every pool is fully collateralized.

Trading integrity rules:

- The largest single trade shrinks as the window closes.
- Trading freezes shortly before expiry.

## Pricing: the pm-AMM

Signal pools trade on an implementation of Paradigm's published pm-AMM design (Moallemi and Robinson, November 2024). The pool holds YES reserves `x` and NO reserves `y` with liquidity `L`. With `u = (y - x) / L` the YES price is `Phi(u)`, the standard normal CDF, and the reserves follow closed forms:

```text
y(u) = L * (u * Phi(u) + phi(u))
x(u) = y(u) - L * u
```

Buying `s` YES shares moves `u` to `u + s / L` and costs `y(u') - y(u)`. Liquidity decays with the square root of time left, `L_t = L_0 * sqrt((T - t) / (T - t_0))`, which keeps LP losses uniform in time as the window approaches expiry. The released surplus goes to LPs.

The AMM sits behind an interface on both the program and the TypeScript side, so the official $PREDICT program can replace this implementation later. This is not the $PREDICT program.

## Why prices are trustworthy

The risk engine does not take a single Signal at face value:

- **Depth weighting.** A Signal's price counts in proportion to the liquidity behind it. Thin Signals are pulled toward a quiet-market baseline. See [Risk engine](/docs/risk-engine).
- **Monotone projection.** The score is computed on the closest arbitrage-free surface, so one mispriced cell cannot spike it.
- **Live signals.** Drift, confidence and divergence streaks from the oracle feed into the score directly. A feed that is already 5% off is never averaged away.
