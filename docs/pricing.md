---
title: Prices, mark and funding
summary: The staked reference median, the guarded mark price and funding, with every formula.
order: 8
---

# Prices, mark and funding

Canary Markets uses three prices. The **trading price** comes from Pyth. The **reference price** is an independent stake-weighted median. The **mark price** is what positions are valued at. This page gives the exact formulas the programs run. Code: `programs/oracle_aggregator`, `crates/canary-math/src/mark.rs` and `crates/canary-math/src/funding.rs`.

## Reference price: a stake-weighted median

Staked keepers in the keeper registry can join a feed's publisher set (up to 8). Each publisher posts the median of major exchange tickers (Coinbase, Kraken, Bitstamp, Gemini) with `submit_price`. Switchboard can be added as one more source with a fixed weight.

On every `update_feeds`, the aggregator takes every fresh source and computes

```text
reference = weighted_median({ (price_i, weight_i) })
```

where `weight_i` is the publisher's current registry stake (or `sb_weight` for Switchboard). The weighted median is the smallest price at which the cumulative weight reaches half of the total weight. A source counts only if it is active, has stake, and its price is at most `max_pub_age_secs` old (60 s on devnet). With fewer than `min_sources` fresh sources there is no reference for that update.

Pyth is never one of the sources. The reference exists to measure Pyth's drift, so Pyth cannot vote on it.

**Strikes and slashing.** After each median, a publisher more than `slash_dev_bps` (300 bps on devnet) away from it earns a strike; one inside the bound resets to zero. At `strike_limit` consecutive strikes (5) the keeper registry can slash the publisher's stake and eject it from the set.

**Drift.** The aggregator records

```text
deviation_bps = |trading - reference| / reference * 10,000
```

on every update. Canaries settle on these records and the risk engine reads them.

## Mark price

The mark is the median of three estimates:

```text
basis      = book_weight * (book_mid - index)           book_weight = 0.5
ema_basis  = ema_basis + alpha * (basis - ema_basis)    alpha = 0.2 per update
estimate_1 = index + ema_basis
estimate_2 = book_mid
estimate_3 = reference
raw_mark   = median(estimate_1, estimate_2, estimate_3)
```

`index` is the trading price. With two estimates the median is their mean; with one it is that value.

Two guards follow, in this order:

```text
capped = clamp(raw_mark, ema_mark * (1 - max_move), ema_mark * (1 + max_move))   max_move = 50 bps
band   = max(3 * confidence, 10 bps * index)
mark   = clamp(capped, index - band, index + band)
ema_mark = ema_mark + 0.1 * (mark - ema_mark)
```

The cap stops one update from moving the mark far from its own average. The oracle band always wins, so a thin book can never drag the mark away from the oracle.

**Stale fallback.** If the book has had no two-sided mid for 30 seconds, the basis resets to zero and the mark falls back to the index.

## Funding

Funding moves the perp toward the index. It uses a premium sampled on a guarded cadence, so one crank at an extreme moment cannot set the rate.

```text
premium     = (mark - index) / index
sample only if now - last_sample >= 5 s
ema_premium = ema_premium + 0.2 * (premium - ema_premium)
rate        = 0                                       if |ema_premium| <= 1 bp (dead band)
            = clamp(ema_premium, -5 bps, +5 bps)      per hour otherwise
cumulative += rate * index * elapsed / 3,600 s
```

Each position stores the cumulative index at its last touch and pays `size * (cumulative_now - cumulative_last)` the next time it is touched. Longs pay when the mark is above the index. No crank has to visit every position.

## Liquidation prices

A liquidation must pass at the trading price. While the two feeds diverge by more than 200 bps, it must also pass at the reference price on consecutive checks. Every liquidation writes a receipt with both results. See [Clearing and safety](/docs/clearing).

## Desert Mode settlement price

If keepers stop, each market settles at the time-weighted average of the reference over the last 30 minutes of the oracle ring, ending at the feed's last update `t_end`:

```text
each observation k holds its price until the next one (or t_end)
twap = sum(price_k * covered_k) / sum(covered_k)    covered_k = its time inside [t_end - 1,800 s, t_end]
```

An observation from before the window carries into it. If no observation covers the window, the latest reference is used, and with an empty ring the last mark.
