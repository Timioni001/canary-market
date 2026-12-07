---
title: Risk API
summary: Read feed risk scores, canary odds and limits from REST, WebSocket or directly on-chain.
order: 6
---

# Risk API

Canary Markets publishes its feed risk score, canary odds and live limits so that other perp exchanges, lending protocols and vaults can use them. There are three ways in.

## 1. On-chain (any Solana program)

The risk controller's market account holds the current state, smoothed score, raw score and limits. Any program can read it directly, without a CPI, and gate its own behavior on it, for example:

- a lending market that stops accepting a collateral while its feed is Critical or worse;
- a vault that pauses rebalancing while canary odds are elevated.

The account is `RiskMarket` in the `risk_controller` program, at the PDA `["risk", feed]`. Fields of interest (fixed point values are `i128` with 12 decimals):

| Field | Meaning |
|---|---|
| `state` | 0 Normal, 1 Elevated, 2 Critical, 3 Halted |
| `ema` | Smoothed feed risk score, 0 to 1 |
| `last_score` | Latest raw score |
| `max_leverage` | Live max leverage |
| `margin_mult` | Live margin multiplier |
| `oi_cap_live`, `account_cap_live` | Live open interest and account caps |
| `reduce_only` | 1 while Halted |
| `pools` | The canary pool behind each grid cell |

From TypeScript, the client in `client/` loads every program with its IDL:

```ts
import { connect } from "./client/programs.ts";

const programs = connect();
const risk = await programs.riskController.account.riskMarket.fetch(riskMarketKey);
const halted = risk.state === 3;
```

### The risk oracle account

For programs that should not depend on the risk controller's internal layout, every market also has a **risk oracle** account: a frozen, versioned copy of what an integrator needs, rewritten on every `update_risk`. It lives at the PDA `["risk_oracle", risk_market]` under the risk controller and is 320 bytes: an 8-byte discriminator, then `RiskOracleV1`.

| Field | Meaning |
|---|---|
| `version` | 1. New fields only ever go in a new version |
| `state` | 0 Normal, 1 Elevated, 2 Stressed, 3 Halted |
| `reduce_only`, `stale` | 1 when the market is reduce-only, or the trading feed was stale at the update |
| `score_bps`, `ema_bps` | Canary Score and its smoothed value, 0 to 10,000 |
| `deviation_bps` | Trading feed against the independent reference |
| `margin_mult_bps`, `max_leverage_milli` | Live margin multiplier (10,000 = 1x) and max leverage times 1,000 |
| `oi_cap`, `account_cap` | Live caps, whole quote units |
| `slot`, `unix_ts` | When it was written |
| `thresholds_bps`, `horizons_secs`, `odds_bps` | The canary grid and the YES odds of each cell |

**Rust.** The `canary-risk-oracle` crate (`crates/canary-risk-oracle`, `no_std`, depends only on `bytemuck`) checks the owner, discriminator and version, then views the data in place:

```rust
let oracle = canary_risk_oracle::read(account.owner.as_ref(), &account.try_borrow_data()?)?;
if oracle.is_stale(clock.slot, 150) { /* refuse */ }
let odds = oracle.odds(500, 3_600);                       // YES odds of a 5% drift within an hour
let ltv = canary_risk_oracle::example_ltv_bps(oracle, 8_000);
```

**Example program.** `examples/canary-lender` is a complete native program that sets a loan-to-value ratio from the oracle. It refuses data older than 150 slots, lends nothing on a halted or stale feed, scales the base LTV by the room left under the score and returns the result as return data.

**TypeScript.** `client/risk-oracle.ts` applies the same checks and the same example policy:

```ts
import { readRiskOracle, isStale, oddsFor, exampleLtvBps } from "./client/risk-oracle.ts";
import { riskOraclePda } from "./client/pda.ts";

const info = await connection.getAccountInfo(riskOraclePda(riskMarketKey));
const oracle = readRiskOracle(info!.owner, info!.data);
const ltv = exampleLtvBps(oracle, 8_000);
```

## 2. REST

Base URL: the indexer (`NEXT_PUBLIC_INDEXER_URL`). All routes are `GET`, return JSON, newest first, and accept `?limit=` up to 1000. CORS is open.

| Route | Returns |
|---|---|
| `/health` | Liveness and ingest lag in milliseconds |
| `/live` | Latest on-chain state: markets, feeds, risk and canary cells, vaults, exchange |
| `/risk/surface?risk_market=` | Score and surface snapshots over time |
| `/risk/feed?risk_market=&field=` | State and limit changes (the Risk Feed) |
| `/feed?market_id=` | Trading feed vs reference observations |
| `/canary/pools?feed=&status=` | Canary pools |
| `/canary/trades?pool=&kind=` | Canary trades |
| `/fills?market=&maker=&taker=` | Perp fills |
| `/orders?market=&account=` | Orders |
| `/funding?market=` | Funding updates |
| `/liquidations?market=&account=&kind=` | Liquidations |
| `/positions?account=&market=` | Position changes |
| `/events?name=&program=` | Every decoded event |

Example: the current risk state of every market.

```bash
curl -s "$INDEXER_URL/live" | jq '.markets[] | {symbol, state: .risk.state, score: .risk.ema, maxLeverage: .risk.maxLeverage}'
```

Fixed-point values are strings with 12 decimals. Divide by `1e12`.

## 3. WebSocket

Connect to `wss://<indexer>/stream`. Messages:

```json
{ "type": "live", "slot": 0, "at": 0, "markets": [], "exchange": {}, "vaults": [], "accounts": [] }
{ "type": "row", "table": "limit_changes", "values": { } }
```

`live` arrives whenever chain state changes. `row` arrives for each new indexed row in any table.

## Keeper health

The keeper serves `GET /health` (JSON: `ok`, `lastLoop`, queue depth and per-task counters) and `GET /metrics` (Prometheus text).

## Risk states

| Value | State | Meaning for integrators |
|---|---|---|
| 0 | Normal | Feed healthy |
| 1 | Elevated | Odds of feed failure above normal. Tighten. |
| 2 | Critical | Failure likely. Prices come from the reference. |
| 3 | Halted | Reduce-only. Do not open new risk on this feed. |
