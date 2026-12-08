---
title: Reflexes and the risk engine
summary: How Signal odds become the Canary Score, four states and the Reflexes that set live limits.
order: 3
---

# Reflexes and the risk engine

Reflexes are the automatic responses of the exchange. The risk controller turns the Signal surface into one feed risk score (the Canary Score), then into live limits that the perp engine reads on every order and liquidation. All formulas live in `crates/canary-math` and run unchanged in the programs, the simulator and the tests.

## 1. The score

For each cell of the surface (threshold `t` in basis points, horizon `h`):

**Cell weight.** Short windows and large drifts matter most. A 10% drift within 15 minutes is the event that bankrupts a vault.

```text
w = (t / 100) / sqrt(h in minutes)
```

**Depth shrinkage.** A Signal with little liquidity behind it is pulled toward its quiet-market baseline `b`. `D0` is the depth at which a Signal carries half its weight (2,000 USDC by default).

```text
p_eff = (depth * p + D0 * b) / (depth + D0)
```

**Excess over baseline.** Only odds above normal count.

```text
excess = max(0, p_eff - b) / (1 - b)
surface = sum(w * excess) / sum(w)
```

The surface term is computed on the monotone projection of the surface (weighted pool-adjacent-violators over rows and columns), so a single mispriced Signal cannot spike it.

**Blend with live oracle signals.** Each signal is normalized to [0, 1] and saturates at a full level.

| Signal | Weight | Saturates at |
|---|---|---|
| Surface (above) | 0.60 | 1 |
| Drift between trading feed and reference | 0.25 | 5% |
| Trading feed confidence / price | 0.10 | 2% |
| Consecutive diverging updates | 0.05 | 20 updates |

```text
blend = weighted mean of the four signals
score = max(blend, 0.85 * max(drift signal, confidence signal))
```

If the trading feed has not updated for 60 seconds the score is forced to 1.

## 2. Smoothing and states

The score is smoothed with an exponential moving average (`alpha = 0.3`), then passed through a state machine with hysteresis:

| State | Enter at | Exit below | Max leverage | OI and account caps | Margin multiplier | Mode |
|---|---|---|---|---|---|---|
| Normal | | | 20x to 15x | 100% to 90% | 1.00x | open |
| Elevated | 25 | 18 | 15x to 8x | 90% to 60% | 1.00x to 1.25x | open |
| Critical | 50 | 40 | 8x to 3x | 60% to 30% | 1.25x to 1.75x | open |
| Halted | 80 | 65 | 2x to 1x | 25% to 10% | 2.00x to 2.50x | reduce-only |

Entering a state takes 2 consecutive updates above its level. Leaving takes 6 below its exit level. Within a state, limits move continuously along a curve as the smoothed score crosses the band.

## 3. Rate caps

Limits move toward their target by at most a fixed step per window of 10 slots. Tightening steps are larger than loosening steps, so the market protects itself quickly and relaxes slowly.

| Limit | Tighten per window | Loosen per window |
|---|---|---|
| Max leverage | 4x | 1x |
| OI and account caps | 25% | 5% |
| Margin multiplier | 0.25 | 0.05 |

Every state change and limit change is emitted as an on-chain event and shown on the [Risk Feed](/app/risk).

## 4. Liquidation needs both prices

A position is liquidated only if it is unhealthy at the mark **and** at the independent reference. A position that is healthy at the reference is never liquidated, whatever the trading feed prints. While a market is diverging, the account must also be liquidatable at the trading price.

Liquidations also need confirmations in distinct slots. The count rises with the risk state (0, 2, 4, 6) and adds 4 while the feeds disagree by more than 2%.

This rule is why replays show zero false liquidations with Instinct on, against 108 to 151 with it off.

## 5. Reference failover

A market is **diverging** when its risk state is Critical or worse, or the trading feed is more than 2% from the reference. While diverging, the index price (and so the mark, the order price band, liquidation and takeover prices) comes from the independent reference, never from the protected feed. When the feeds agree again, the trading feed takes over.

## 6. Margin

One margin account holds collateral and positions across every market. Each market contributes `notional * weight * multiplier` to initial and maintenance margin. The weight is the larger of the market's base weight and `1 / max leverage`. Both the multiplier and max leverage come live from the risk controller. Funding settles lazily against a cumulative index: longs pay when the mark trades above the index.

## 7. Liquidation waterfall

1. Close against the order book.
2. Liquidator takeover at a discount.
3. Insurance fund covers any remaining deficit.
4. Auto-deleveraging of the most profitable opposing positions, as a last resort.

After every value-moving instruction the programs check the solvency invariant: total claims never exceed collateral plus insurance. See [Security](/docs/security).
