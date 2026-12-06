---
title: Architecture
summary: Six Anchor programs, one shared math crate and the off-chain services around them.
order: 5
---

# Architecture

Canary Markets is six Anchor programs that share one math crate, plus a keeper, trading agents, an indexer and the web app.

## The risk loop

```text
Pyth trading feed ─┐
                   ├─> oracle_aggregator ──> canary (pm-AMM pools, settlement)
Switchboard ref. ──┘          │                     │
                              │                     │ surface
                              ▼                     ▼
                         perp_engine <── risk_controller (score, states, limits)
                              ▲                     │
                              │ execute_hedge       ▼
                              └────────────── protection (LP vault, insurance hedge)

keeper_registry: permissionless cranks with rewards for every step above
```

1. The **oracle aggregator** reads the trading feed and the reference on every update. It records drift, keeps the running maximum drift per canary window and tracks data gaps.
2. **Canary** pools price drift on a 3 x 3 grid and settle against the aggregator's records.
3. The **risk controller** reads the pools, computes the score and writes live limits.
4. The **perp engine** reads those limits on every order, margin check and liquidation.
5. **Protection** buys canaries for traders, LPs and the insurance fund.
6. The **keeper registry** pays keepers to run every crank and slashes duty keepers who let critical tasks lapse.

## Programs

| Program | Role |
|---|---|
| `oracle_aggregator` | Normalizes Pyth (trading) and Switchboard (reference). Records drift per update, keeps per-window max drift and data gaps. Reference failover while diverging. |
| `canary` | pm-AMM YES/NO pools per grid cell. Freeze, deterministic settle, redeem, LP claims, `arb_rebalance` for monotonicity. |
| `risk_controller` | Liquidity-weighted score, EMA, rate caps, hysteresis, limits. |
| `perp_engine` | Central limit order book with a crank-matched event queue, cross margin, funding, dual-price liquidation waterfall, ADL. |
| `protection` | Senior and junior LP vault, insurance-hedge vault, `auto_protect`, one-tap `execute_hedge`, `collect`. |
| `keeper_registry` | Staked keepers. Crank wrappers CPI into the target program, which validates the work, then pay a rate-limited reward. |

Program IDs and explorer links are on the [Status](/app/status) page.

## Shared math: `crates/canary-math`

Fixed-point arithmetic (12 decimals), normal CDF, pm-AMM and LMSR, funding, portfolio margin, the risk score, the controller, the hedge optimizer and the solvency invariant. The programs, the simulator and the tests all call the same functions, so the Replay Lab numbers come from the code that runs on-chain.

## Off-chain services

| Service | What it does |
|---|---|
| Keeper (`keeper/`) | Crank scheduler: oracle updates, risk updates, funding, event queue, settlement, grid rolling. Exposes `/health` and Prometheus `/metrics`. |
| Agents (`keeper/agents/`) | Market makers, momentum traders, canary market makers, informed traders and hedgers that keep devnet markets alive. |
| Indexer (`indexer/`) | Decodes program events from logs or Helius webhooks into Postgres (or memory). Serves REST, a WebSocket stream and a `/live` state document. See [API](/docs/api). |
| App (`app/`) | Next.js static export. Landing page, eight app screens, docs and litepaper. |

## Hosting

Everything is designed to run on Cloudflare: the app as static assets on Workers, the indexer API on a Worker, live streams on Durable Objects with WebSocket hibernation, and keeper loops on Durable Object alarms. See `cloudflare/README.md` in the repository.

## Repository layout

```text
programs/            six Anchor 1.2 programs (zero-copy feed, book and queue)
crates/canary-math   shared risk, AMM, margin and hedge math
sim/                 event-driven simulator and incident replays
client/              TypeScript client: PDAs, decoders, AMM and hedge math, Trader
keeper/              crank scheduler; keeper/agents trading agents
indexer/             event ingest, store, REST, WebSocket, Helius webhook
scripts/             setup.ts (devnet bootstrap), demo.ts (scenario runner)
app/                 web app
docs/                these docs and the litepaper
```
