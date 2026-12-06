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
