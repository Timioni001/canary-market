# Canary

**Canary is a perpetuals exchange on Solana with a built-in brain called Instinct that senses bad prices before they land and tightens risk by reflex.**

<p>
  <a href="https://canary-markets.timioni1490.workers.dev"><b>Live app</b></a> ·
  <a href="https://canary-markets.timioni1490.workers.dev/docs">Docs</a> ·
  <a href="https://canary-markets.timioni1490.workers.dev/litepaper">Litepaper</a> ·
  <a href="SUBMISSION.md">Submission pack</a>
</p>

![Incident replay: Instinct off vs on](docs/charts/comparison.png)

| Term | What it means |
|---|---|
| **Canary** | The perp exchange: order book, margin, funding and liquidation on Solana. |
| **Instinct** | The brain. It senses price feed risk across every market. |
| **Signals** | The contracts inside Instinct. Fully collateralized YES and NO outcome contracts, priced by a pm-AMM, on whether a feed drifts from an independent reference. |
| **Canary Score** | One number from 0 to 100 that Instinct reads from the Signals. |
| **Reflexes** | The automatic responses: max leverage, position limits, margin and halts. |
| **Canary Shield** | One-tap cover that pays if the feed breaks. |

Built for the Solana Perps and Prediction Markets hackathon. Runs on Solana devnet with test tokens only.

> **Status.** All six Anchor programs are deployed to Solana devnet and upgraded with the architecture upgrades below (IDs in the table, built with Agave and Anchor 1.2.2), plus the native `risk_verifier` program for Proof of Risk. Their upgrade authority and the dUSDC test mint (`AREgYYFt6Jfgi7KUQVJVQYL6RgkYw3PWZu2BhgqsFQjs`) belong to the owner wallet `8DSyr7upb7gJ2nmibf8njufk7hAQ5W48runcqEauuWdJ`. `npm run setup` has initialized the SOL-PERP market, the reference feed (a stake-weighted median of staked publishers; Switchboard is optional), the risk market and its risk oracle, both vaults, the keeper registry and all nine Signal pools. The keeper has run oracle, risk, funding and settlement cranks on devnet, and a proof of the Canary Score was verified on chain. The keeper, agents and indexer have no always-on host yet, so on-chain numbers go stale while they are stopped. The web app, docs and litepaper are live at **https://canary-markets.timioni1490.workers.dev**. Prices there are live from Pyth for the classic coins the Pyth key covers plus those Pyth updates on devnet. The faucet sends real devnet dUSDC and SOL. Views that need a running indexer stream from the protocol simulator and are labeled "Devnet · simulation".

---

## The problem

Every perp exchange trusts a single number. Liquidations, funding and margin all key off the price feed. When the feed prints a bad price (a thin venue gets pushed, one exchange prints 35% off for a few seconds, an aggregator lags), the engine acts on it instantly. Traders are liquidated at prices that never really traded, the vault absorbs the remainder, and auto-deleveraging closes profitable traders to cover the gap. Static risk limits cannot see it coming.

Recent cases (sources are linked on the landing page):

- **SK Hynix perp, July 27, 2026 (23:00 UTC):** about 960 accounts liquidated for about $57M in a feed-driven move. Figures from MarketsAlpha's on-chain analysis; not confirmed by the venues.
- **POPCAT, Hyperliquid:** about $4.9M of bad debt left with the HLP vault after a thin-market manipulation.
- **JELLY, Hyperliquid (March 2025):** a squeeze on a thin token that ended with the venue delisting the market and settling it at a price its validators chose.

## The solution

1. **Instinct senses the feed.** For each market, a 3 x 3 grid of YES/NO Signals on drifts of 2%, 5% and 10% within 15 minutes, 1 hour and 4 hours. They trade on an implementation of Paradigm's published pm-AMM design for outcome tokens and settle deterministically against an **independent reference** (Switchboard On-Demand), never the feed being protected.
2. **Reflexes set the limits.** A liquidity-weighted score over the surface is smoothed, rate-capped and passed through a hysteresis state machine (Normal, Elevated, Critical, Halted). Each state sets max leverage, OI caps, account caps, a margin multiplier and reduce-only.
3. **Hedge in one tap.** Traders and LPs buy the cheapest Signal basket that covers a chosen share of their loss if the feed breaks. The insurance-hedge vault does the same automatically, so it gains when the risk is real.
4. **Solvency first.** A position is liquidated only if it is unhealthy at both the trading feed and the independent reference, with confirmations in distinct slots. If the trading feed drifts 7%, positions that are healthy at the reference price are not liquidated; only genuinely unhealthy positions go through the waterfall.
5. **Reference failover.** When the trading feed moves too far from the independent reference, the exchange prices margin, orders and liquidations from the reference until the two agree again.
6. **Liquidation waterfall.** A four-step waterfall (book, liquidator takeover, insurance, ADL) and a solvency invariant checked in every value-moving handler.

### Reflexes: the risk controller (default perp profile)

| State | Enter / exit score | Max leverage | OI and account caps | Margin | Mode |
|---|---|---|---|---|---|
| Normal | below 25 | 20x to 15x | full | 1.00x | open |
| Elevated | enter 25, exit 18 | 15x to 8x | 90% to 60% | up to 1.25x | open |
| Critical | enter 50, exit 40 | 8x to 3x | 60% to 30% | up to 1.75x | open |
| Halted | enter 80, exit 65 | 2x to 1x | frozen | up to 1.75x | reduce-only |

Entering a state takes 2 confirmed updates above its level; leaving takes 6 below the exit level. Leverage tightens by up to 4x per window and loosens by at most 1x per window.

### Canary settlement

YES if the running max deviation recorded by the oracle aggregator during the window reached the threshold. Otherwise VOID (pays 0.50 per share) if the reference had a data gap longer than the limit. Otherwise NO. Settlement is permissionless and pays a keeper reward. One YES plus one NO always redeems for 1 USDC.

---

## Architecture: body and brain

| Part | Role | Programs and services |
|---|---|---|
| **Perp engine** (the body) | Order book perps with portfolio margin, funding, dual-price liquidation and Fair Liquidation Receipts. | `perp_engine` |
| **Instinct** (the brain) | Nine Signals per market price the chance the feed drifts 2%, 5% or 10% within 15 minutes, 1 hour or 4 hours. They settle on a staked reference median, never on the feed they watch. | `canary`, `oracle_aggregator` |
| **Reflexes** (the risk controller) | Turn the Signals into the Canary Score, four risk states and rate-capped limits that the perp engine reads on every order. Each change is public and has a ZK Proof of Risk. | `risk_controller`, `risk_verifier` |
| **Shield and vault** (protection) | Canary Shield buys the cheapest Signal basket that covers a trader's loss. A tranched LP vault and the insurance fund hedge themselves by reflex. | `protection` |
| **Desert Mode** (the exit) | If keepers stop for a day anyone can freeze the exchange and every user exits at the reference TWAP. | `perp_engine`, `protection`, `canary` |

Keepers registered in `keeper_registry` crank every step and are paid per crank.

## Architecture

```mermaid
flowchart LR
  PY[Pyth trading feed] --> OA
  SB[Staked publishers<br/>reference median] --> OA
  OA[oracle_aggregator<br/>drift, health, windows] --> CA[canary<br/>pm-AMM pools, settlement]
  OA --> PE
  CA -- surface --> RC[risk_controller<br/>score, states, limits]
  RC -- live limits --> PE[perp_engine<br/>CLOB, margin, funding, liquidation]
  RC --> PR[protection<br/>tranched LP vault, insurance hedge]
  RC -- risk oracle --> RV[risk_verifier<br/>Groth16 proof of the score]
  PR -- buys canaries --> CA
  PR -- execute_hedge --> PE
  KR[keeper_registry<br/>permissionless cranks, rewards] --> OA & RC & PE & CA & PR
  subgraph Off-chain
    K[keeper] --> KR
    AG[agents<br/>MMs, momentum, informed, hedgers]
    IX[indexer<br/>REST, WebSocket, Helius webhook] --> APP[web app]
  end
```

A rendered diagram is also on the landing page (`/#architecture`).

### Architecture upgrades

| | Upgrade | What it does | Docs |
|---|---|---|---|
| U1 | Desert Mode | If no keeper cranks for a day, anyone can make the exchange withdraw-only and exit at the 30-minute reference TWAP, in the browser or with `npm run desert-exit` | [Clearing](docs/clearing.md#desert-mode) |
| U2 | Staked reference oracle | Stake-weighted median of up to 8 staked publishers with strikes and slashing; capped mark and funding | [Pricing](docs/pricing.md) |
| U3 | Liquidation receipts | Every liquidation emits both prices and both health checks, viewable at `/app/receipt?sig=` | [Clearing](docs/clearing.md#liquidation-receipts) |
| U4 | Proof of solvency | A Merkle root of every balance every ten minutes; Verify my balance rebuilds it in the browser | [Clearing](docs/clearing.md#proof-of-solvency) |
| U5 | Simple and Pro modes | A three-tap trade screen with Canary Shield on by default, and the full terminal | [App](https://canary-markets.timioni1490.workers.dev/app/trade) |
| U6 | Risk oracle | A versioned account per market, the `canary-risk-oracle` crate, a TypeScript reader and `examples/canary-lender` | [API](docs/api.md#the-risk-oracle-account) |
| U7 | Bonded markets | Permissionless listing with an isolated-margin bond priced by the market's own Signal odds | [Markets](docs/markets.md#bonded-permissionless-markets) |
| U8 | Outcome tokens | YES and NO tokens with split, merge, redeem, nested merges and an escrowed order book | [Markets](docs/markets.md#outcome-tokens) |
| U9 | Ghost fills | A queued maker fill locks withdrawals and Desert exits for that account until it is cranked | [Clearing](docs/clearing.md#escrow-at-match-time) |
| U10 | Optimistic resolution | Bonded propose and dispute when a pool's oracle record is missing, with stake votes | [Markets](docs/markets.md#optimistic-resolution) |
| U11 | Clearing layer | Liquidation, insurance, junior tranche, senior tranche, then auto-deleveraging after a grace period | [Clearing](docs/clearing.md#the-loss-waterfall) |
| U12 | Proof of Risk | A Noir circuit proves the score's surface term from the risk oracle; verified on devnet in 507,828 compute units | [Proof of Risk](docs/proof-of-risk.md) |
| U13 | Private positions | Researched and designed (Arcium encrypted batches, Token-2022 confidential balances, viewing keys); not built | [Roadmap](docs/private-positions.md) |

Every change is listed in [CHANGELOG.md](CHANGELOG.md).

| Program | Role | Program ID |
|---|---|---|
| `oracle_aggregator` | Normalizes Pyth (trading) and builds the reference as a stake-weighted median of staked publishers (Switchboard optional), records drift per update, keeps per-window max drift and data gaps, reference failover while diverging | `ASeYF3d13EnNW9witTBxpsrrioLcywQ4HGPS1sVqviyk` |
| `canary` | pm-AMM YES/NO pools per grid cell, freeze, deterministic settle, redeem, LP claims, `arb_rebalance` for monotonicity | `3Mqz3BsNzT4fNBkALBh9pXUc92bFiamWBzmgCWdsubPx` |
| `risk_controller` | Liquidity-weighted score, EMA, rate caps, hysteresis, limits | `5XPoBeJK3udoBLkHGYPGLkV6bZMVxXeG1HU1MNY98M26` |
| `perp_engine` | Central limit order book with crank-matched event queue, cross margin, funding, dual-price liquidation waterfall, ADL | `4wPL4GWm4nXnivfZYpVKxQ4Rcwh362C7AygDs5cAB3ph` |
| `protection` | Senior/junior LP vault, insurance-hedge vault, `auto_protect`, one-tap `execute_hedge`, `collect` | `934xZ1NLcTbxxqAaKDcK5Z69v4Myg8wgVw5C7BN6JEse` |
| `keeper_registry` | Permissionless crank wrappers with rewards and task dedupe | `5TxNXmTgDPfpR4yWRW1VTHnfm3Xkae3C3q5nRb6TRYRy` |
| `risk_verifier` | Native program (`zk/verifier`): verifies a Groth16 proof of the Canary Score surface term against the risk oracle | `4ot5FPHGWwTvA2T8mt92QSS9152Edv1D7JZusPAGJC81` |

Repository layout:

```
programs/         six Anchor 1.2 programs (zero-copy feed, book and queue)
crates/canary-math  fixed point, normal CDF, pm-AMM and LMSR, funding, margin, risk score, controller, hedge optimizer
crates/canary-risk-oracle  reader for the risk oracle account, for other programs
examples/canary-lender     example program that sets its LTV from the risk oracle
zk/               Noir circuit for the Canary Score (risk_score) and its Solana verifier
sim/              event-driven simulator and incident replays (Canary on vs off)
client/           TypeScript client: PDAs, decoders, AMM and hedge math, Trader
keeper/           crank scheduler and planner; keeper/agents trading agents
indexer/          event ingest, Postgres or in-memory store, REST, WebSocket, Helius webhook
scripts/          setup.ts (devnet bootstrap), demo.ts (section 7 scenario runner), desert-exit.ts, prove-risk.ts
app/              Next.js web app: landing page and seven app screens
docs/charts/      replay charts and results table
```

---

## Replay results

`cargo run -p canary-sim --release` replays four incidents with the same seeds, once with Instinct off (static 20x limits, single-feed liquidation) and once on (live limits, and liquidation only when the position is also unhealthy at the reference). Output goes to `app/public/replays` (the Replay Lab) and `docs/charts`.

| Incident | Bad debt (off / on) | Attacker profit (off / on) | False liquidations (off / on) | Vault drawdown (off / on) | Peak state | Min max leverage |
|---|---|---|---|---|---|---|
| Thin-token pump into the vault | $0 / $0 | $8.16M / -$78.7k | 148 / 0 | $8.54M / $95.7k | Halted | 1.8x |
| Single bad print | $1.70M / $0 | $0 / $0 | 151 / 0 | $25.3k / $11.9k | Elevated | 10.8x |
| Oracle flash crash | $0 / $0 | $0 / $0 | 136 / 0 | $74.2k / $10.8k | Halted | 1.8x |
| Demo: 7% feed drift | $0 / $0 | $0 / $0 | 108 / 0 | $113.5k / $52.2k | Halted | 1.8x |

A false liquidation is one where the account was healthy at the reference price. With Instinct on there are none in any replay. These are simulations of the protocol logic (the same `canary-math` code the programs use), not on-chain results. Charts: `docs/charts/*.svg` (PNG copies alongside).

| Thin-token pump | Single bad print |
|---|---|
| ![Thin-token pump replay](docs/charts/thin-pump.png) | ![Single bad print replay](docs/charts/bad-print.png) |
| **Oracle flash crash** | **Demo: 7% feed drift** |
| ![Oracle flash crash replay](docs/charts/flash-crash.png) | ![Demo drift replay](docs/charts/demo-drift.png) |

---

## How to run

Requirements: Node 22+, Rust stable. For the programs: Solana CLI (Agave) and Anchor 1.2.2.

### Tests

```bash
npm install && (cd app && npm install) && (cd cloudflare/api && npm install)
cargo test --workspace          # 147 Rust tests: math, programs (host-checked logic), risk oracle crate, example lender, simulator
cargo test --manifest-path zk/verifier/Cargo.toml  # 3 Proof of Risk verifier tests
nargo test --program-dir zk/risk_score             # 3 circuit tests (Noir 1.0.0-beta.22)
npm test                        # 63 TypeScript tests: client, keeper, agents, indexer, scripts
(cd app && npm test)            # 31 app tests: pm-AMM math, Pyth accounts, market catalog, chain reads, modes, docs, Reflexes
(cd cloudflare/api && npm test) # 16 API Worker tests: faucet, waitlist, Turnstile, drip transaction, prices
npm run typecheck
```

### Web app (simulation mode, no chain needed)

```bash
cd app && npm run dev           # http://localhost:3000
```

`app` env: `NEXT_PUBLIC_INDEXER_URL` (switches every screen to live chain data), `NEXT_PUBLIC_RPC_URL` (default devnet), `NEXT_PUBLIC_SITE_URL` (metadata, sitemap), `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (faucet and waitlist). `npm run build` writes a static export to `app/out`, including security headers, and `npx wrangler deploy` serves it from Cloudflare Workers. Hosting, the API Worker and CI deploys are described in [cloudflare/README.md](cloudflare/README.md). The docs and litepaper are rendered from `docs/*.md` at `/docs` and `/litepaper`.

### Devnet

```bash
# demo-feed adds set_demo_price to oracle_aggregator (demo step 5). It only exists there, so build per program.
anchor build -p oracle_aggregator -- --features demo-feed
for p in canary risk_controller perp_engine protection keeper_registry; do anchor build -p $p; done
anchor deploy --provider.cluster devnet  # about 5.6 SOL of buffers and rent for all six
# program IDs are already synced in Anchor.toml, the programs, client/ids.ts and app/lib/site.ts

export RPC_URL=https://devnet.helius-rpc.com/?api-key=...   # or any devnet RPC
export KEYPAIR=~/.config/solana/id.json                      # ~3 devnet SOL
export SWITCHBOARD_FEED=<optional: a Switchboard On-Demand SOL/USD pull feed as an extra reference source>
npm run setup        # dUSDC mint, feed, risk market, registry, vaults, exchange, SOL-PERP, canary grid, agent wallets
npm run keeper       # KEEPER_ROLL_GRID=1 COLLATERAL_MINT=<dUSDC> to keep the grid rolling; /health and /metrics on KEEPER_PORT
npm run agents       # market makers, momentum, canary MMs, informed traders, hedgers
npm run indexer      # DATABASE_URL (optional Postgres), INDEXER_PORT (8787), WEBHOOK_SECRET for Helius webhooks
npm run demo         # section 7 scenario
npm run prove-risk   # NARGO and SUNSPOT binaries: prove the Canary Score and verify it on chain
npm run desert-exit  # Desert Mode: leave with your funds if keepers stop
```

`setup` writes `.canary/devnet.json`; agent keypairs go to `.agents/`. Both are git-ignored.

### The demo scenario

`scripts/demo.ts` runs the brief's section 7 steps against devnet and logs each one with explorer links: seed check, Trader A's 10x long and one-tap hedge, informed agents buying YES, the state climbing and the vault auto-protecting, the demo feed drifting 7% below the reference, settlement, Trader A redeeming and the vault collecting, then a pointer to the Replay Lab. The keeper and agents do the cranking, so run them first. It records nothing.

Step 5: the trading feed drifts 7% from the reference. Positions that are healthy at the reference price are not liquidated; only genuinely unhealthy positions go through the liquidation waterfall. The script reports what actually happens.

---

## Why Solana

A risk surface that reprices continuously, and limits that update every few seconds, need fast, cheap transactions and parallel execution. The oracle crank runs every couple of slots, the risk update every ten, and nine Signal pools trade alongside the order book. On Solana each of these touches its own accounts, so they execute in parallel and cost fractions of a cent. Zero-copy accounts let the feed keep a 128-entry observation ring and 24 settlement windows on chain, so settlement is a deterministic read of on-chain history rather than an off-chain claim.

## Reused code and what was built during the hackathon

Everything in this repository was written during the hackathon, starting from an empty repo. No code was copied from other projects, apart from the shadcn/ui component sources that its CLI adds to `app/components/ui-kit`. The Signal market maker is an implementation of Paradigm's published pm-AMM design for outcome tokens ("pm-AMM: A Uniform AMM for Prediction Markets", 2024), written from scratch in `canary-math`. It is not the $PREDICT program.

Libraries used (not modified): Anchor, anchor-spl, the Solana web3.js and SPL Token clients, `@switchboard-xyz/on-demand` (reference price updates), Pyth's PriceUpdateV2 account format (read directly; the push-oracle PDA is derived in `client/pda.ts`), `pg`, `ws`.

### Open-source UI components

| Package | Use | License |
|---|---|---|
| Next.js 16, React 19 | App framework, static export | MIT |
| Tailwind CSS v4, tw-animate-css | Styling, animation utilities | MIT |
| shadcn/ui (Accordion, Button, Dialog, Skeleton, Slider, Switch, Table, Tabs, Tooltip) | Component source copied into `app/components/ui-kit` | MIT |
| Magic UI Marquee | "Built with" strip on the landing page, added through the shadcn registry into `app/components/ui-kit` | MIT |
| next-themes | Light and dark theme, following the system setting by default | MIT |
| Radix UI | Accessible primitives under shadcn/ui | MIT |
| class-variance-authority, clsx, tailwind-merge | Class helpers used by shadcn/ui | Apache-2.0 / MIT |
| lucide-react | Icons | ISC |
| TradingView Lightweight Charts | Price and score charts (attribution in the app) | Apache-2.0 |
| TanStack Query | Indexer data fetching and caching | MIT |
| Sonner | Toasts | MIT |
| Solana wallet adapter (react, react-ui) | Wallet connection | Apache-2.0 |
| Fontsource Geist, Geist Mono, Outfit | Fonts, self-hosted via `next/font/local` | OFL-1.1 |
| marked | Renders the docs and litepaper Markdown at build time (no browser code) | MIT |
| Cloudflare Turnstile | Bot check for the faucet and the waitlist | Cloudflare service |
| Wrangler | Cloudflare deploys | MIT / Apache-2.0 |
| @solana/kit, @solana-program/token, @solana-program/system | Faucet transactions in the API Worker | MIT |

## Helius / OrbitFlare

The indexer accepts Helius raw webhooks (`POST /webhook`, `indexer/logs.ts`), and any devnet RPC URL works for the keeper and agents, including Helius. The programs are deployed but the keeper and indexer have not run yet, so neither Helius nor OrbitFlare has been used in a live run. Update this section once they do.

## The Signal AMM and $PREDICT

Every Signal pool, the risk score's liquidity weights and the hedge optimizer depend on the market maker. Canary ships an implementation of Paradigm's published pm-AMM design for outcome tokens. It is not the $PREDICT program: during the build there was no public $PREDICT program interface to integrate against. Check eligibility with the PREDICT team before submitting to their bounty.

The AMM sits behind an interface so the official $PREDICT program can be swapped in later without changes elsewhere:

- **Math:** `canary_math::amm::PoolCurve` (reserves, liquidity, time decay). `Book<A: PoolCurve = PmAmm>` in `programs/canary/src/book.rs` prices, trades and pays out through it.
- **On chain:** each `Pool` records `amm_kind` and `amm_program`. `programs/canary/src/backend.rs` routes `load` and `store` by kind: `AMM_NATIVE_PM` (0) is the built-in pm-AMM; `AMM_EXTERNAL` (1) is reserved for a CPI backend and returns `AmmBackendUnavailable` until one is wired in. The risk controller and protection program read pools only through `canary::backend::load`, so they do not change.
- **Off chain:** `client/amm.ts` defines `CanaryAmm` (`priceYes`, `sharesForBudget`) and `ammFor(pool)`. The keeper, agents, indexer and demo script call `ammFor`, never the pm-AMM directly.

To add $PREDICT: implement `PoolCurve` (or a CPI adapter) for it, handle `AMM_EXTERNAL` in `backend.rs`, return its client from `ammFor`, and create pools with `amm_kind = 1`.

## Design

Black and white, light and dark. The theme follows the system setting and can be switched in the top bar. Colors are CSS variables mapped through Tailwind v4 (`app/app/globals.css`), shadcn style, so components never hard-code a color. Charts read the same variables at runtime and repaint when the theme changes. Status colors (green and red for profit, loss, buy and sell) are kept for now and meet WCAG AA in both themes.

Brand assets in `app/public`: `brand/canary-mark-black.svg` and `brand/canary-mark-white.svg`, PNG lockups in `brand/`, per-theme favicons (`icon-light-*.png`, `icon-dark-*.png`, `apple-touch-icon-*.png`, and `icon.svg`, which switches with the system theme), and OG images `og-light.png` and `og-dark.png` (the metadata uses the dark one).

Legal pages: `/legal/risk` (risk disclosure) and `/legal/terms`. The terms are a plain-English placeholder and need a lawyer's review before any real-money use.

## Known gaps

- **Integration tests.** The programs are deployed, initialized and cranked on devnet and pass the logic-level tests (`cargo test`). Anchor integration tests against a local validator are still to be written.
- **Proof of Risk checks the score but does not gate it.** `update_risk` applies the score on chain at once; the proof is an independent check. Gating would need about 1.5M compute units in one transaction, above Solana's 1.4M limit. The proving keys come from a single-party setup, which is fine for devnet only. See [Proof of Risk](docs/proof-of-risk.md#limits).
- **Private positions** (U13) are designed, not built. See [the roadmap](docs/private-positions.md).
- **Keeper, agents and indexer** run as Node processes, not on Cloudflare yet. See [cloudflare/README.md](cloudflare/README.md).
- **Trident fuzzing** targets for perp_engine, canary and protection are not written yet; the solvency and monotonicity invariants are covered by property tests in `canary-math`.
- **Simulated data in the app** is labeled as such everywhere. Prices are live from Pyth; oracle incidents and risk numbers are simulated until the keeper runs. The order book on the Trade screen shows generated depth around the mark until the indexer is connected.

## Risk disclosure

Perpetuals and outcome contracts carry risk of loss. Nothing here is financial advice. Devnet only, test tokens only.
