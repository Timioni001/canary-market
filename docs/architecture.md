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
staked publishers ─┘          │                     │
                              │                     │ surface
                              ▼                     ▼
                         perp_engine <── risk_controller (score, states, limits)
                              ▲                     │
                              │ execute_hedge       ▼
                              └────────────── protection (LP vault, insurance hedge)

keeper_registry: permissionless cranks with rewards for every step above,
                 staked price publishers, and stake votes on disputes and slashes
risk_verifier:   checks a Groth16 proof of the score against the risk oracle
```

1. The **oracle aggregator** reads the trading feed and computes the reference, a stake-weighted median of staked publishers, on every update. It records drift, keeps the running maximum drift per canary window and tracks data gaps.
2. **Canary** pools price drift on a 3 x 3 grid and settle against the aggregator's records.
3. The **risk controller** reads the pools, computes the score, writes live limits and publishes a versioned risk oracle any program can read.
4. The **perp engine** reads those limits on every order, margin check and liquidation.
5. **Protection** buys canaries for traders, LPs and the insurance fund. Its vault covers bad debt after insurance and before auto-deleveraging.
6. The **keeper registry** pays keepers to run every crank, slashes duty keepers who let critical tasks lapse and settles disputes by stake vote.
7. The **risk verifier** checks a zero-knowledge proof that the score's surface term was computed from the risk oracle's odds and depths. See [Proof of Risk](/docs/proof-of-risk).

## Programs

| Program | Role |
|---|---|
| `oracle_aggregator` | Normalizes Pyth (trading). Builds the reference as a stake-weighted median of up to 8 staked publishers, with Switchboard as an optional weighted source, and strikes publishers who stray. Records drift per update, keeps per-window max drift and data gaps. Reference failover while diverging. See [Prices, mark and funding](/docs/pricing). |
| `canary` | pm-AMM pools per grid cell with YES and NO SPL tokens (split, merge, redeem), nested merges across thresholds, an escrowed order book and optimistic resolution when the oracle record is missing. Freeze, deterministic settle, LP claims, `arb_rebalance`. See [Listing and canary tokens](/docs/markets). |
| `risk_controller` | Liquidity-weighted score, EMA, rate caps, hysteresis, limits. Writes the risk oracle account (see [API](/docs/api)). |
| `perp_engine` | Central limit order book with a crank-matched event queue, cross margin, guarded mark and funding, dual-price liquidation with receipts, ADL. Desert Mode, solvency roots and bonded permissionless markets. See [Clearing and safety](/docs/clearing). |
| `protection` | Senior and junior LP vault, insurance-hedge vault, `auto_protect`, one-tap `execute_hedge`, `collect`. `backstop` pays bad debt junior first, `desert_withdraw` pays LPs senior first. |
| `keeper_registry` | Staked keepers. Crank wrappers CPI into the target program, which validates the work, then pay a rate-limited reward. Publisher slashing, bond slashing and disputed canary outcomes by majority of stake. |
| `risk_verifier` | Native program (`zk/verifier`). Verifies a Groth16 proof of the Canary Score surface term, rebuilding the public inputs from the risk oracle account. |

Program IDs and explorer links are on the [Status](/app/status) page.

## Shared math: `crates/canary-math`

Fixed-point arithmetic (12 decimals), normal CDF, pm-AMM and LMSR, funding, portfolio margin, the risk score, the controller, the hedge optimizer and the solvency invariant. The programs, the simulator and the tests all call the same functions, so the Replay Lab numbers come from the code that runs on-chain.

## Off-chain services

| Service | What it does |
|---|---|
| Keeper (`keeper/`) | Crank scheduler: reference prices, oracle updates, risk updates, funding, event queue, settlement, grid rolling, the bad-debt backstop and solvency roots. Exposes `/health` and Prometheus `/metrics`. |
| Agents (`keeper/agents/`) | Market makers, momentum traders, canary market makers, informed traders and hedgers that keep devnet markets alive. |
| Indexer (`indexer/`) | Decodes program events from logs or Helius webhooks into Postgres (or memory), including liquidation receipts, solvency roots and clearing events. Serves REST, a WebSocket stream and a `/live` state document. See [API](/docs/api). |
| App (`app/`) | Next.js static export. Landing page, eight app screens, docs and litepaper. |

## Hosting

Everything is designed to run on Cloudflare: the app as static assets on Workers, the indexer API on a Worker, live streams on Durable Objects with WebSocket hibernation, and keeper loops on Durable Object alarms. See `cloudflare/README.md` in the repository.

## Repository layout

```text
programs/            six Anchor 1.2 programs (zero-copy feed, book and queue)
crates/canary-math   shared risk, AMM, margin and hedge math
crates/canary-risk-oracle  reader for the risk oracle account, for other programs
examples/canary-lender     example program that sets its LTV from the risk oracle
zk/                  Noir circuit for the score (risk_score) and its Solana verifier
sim/                 event-driven simulator and incident replays
client/              TypeScript client: PDAs, decoders, AMM and hedge math, Trader
keeper/              crank scheduler; keeper/agents trading agents
indexer/             event ingest, store, REST, WebSocket, Helius webhook
scripts/             setup.ts (devnet bootstrap), demo.ts (scenario runner), desert-exit.ts, prove-risk.ts
app/                 web app
docs/                these docs and the litepaper
```
