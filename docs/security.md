---
title: Security
summary: Invariants, the tests that enforce them, the threat model and what remains before mainnet.
order: 7
---

# Security

Canary Markets runs on devnet with test tokens only. It has not been audited. This page lists what the code guarantees, how each guarantee is tested and what is still open before real money. To report a vulnerability see [SECURITY.md](https://github.com/timioni001/canary-market/blob/main/SECURITY.md).

## Invariants

| # | Invariant | Where it is enforced | Test |
|---|---|---|---|
| 1 | **Solvency.** Total claims (positive trader equity, LP balances, outstanding canary payouts) never exceed collateral plus the insurance fund. | Checked after every value-moving instruction (`canary_math::solvency`) | `perp_engine/tests/solvency.rs::clob_accounting_is_conservative` (property test, up to 120 random operations) |
| 2 | **Canary pools are fully collateralized.** One YES plus one NO always redeems for 1 USDC, and the vault covers every outcome (YES, NO, VOID). | `canary` program | `canary/tests/solvency.rs::vault_covers_every_outcome` |
| 3 | **The pm-AMM stays solvent.** Reserves cover the worst outcome after any sequence of trades. | `canary_math::amm::pmamm` | `canary-math/tests/properties.rs::pmamm_stays_solvent` |
| 4 | **No round-trip profit.** Buying then selling the same shares never returns more than it cost. | pm-AMM math | `properties.rs::no_round_trip_profit` |
| 5 | **Prices move with trades.** Buying YES never lowers the YES price. | pm-AMM math | `properties.rs::prices_monotone_in_trades` |
| 6 | **The score sees an arbitrage-free surface.** The projection used by the score satisfies both monotonicity rules. | `canary_math::surface` | `properties.rs::projection_is_arbitrage_free` |
| 7 | **The score is bounded and monotone.** Always in [0, 1] and never falls when canary odds rise. | `canary_math::surface` | `properties.rs::score_bounded_and_monotone` |
| 8 | **Limits respect rate caps.** No limit moves faster per window than its cap. | `canary_math::controller` | `properties.rs::controller_respects_rate_caps` |
| 9 | **Hedges verify.** Every plan the optimizer produces passes the on-chain verifier. | `canary_math::hedge` | `properties.rs::hedge_plans_verify` |
| 10 | **The LP waterfall conserves value.** Losses hit insurance, then junior, then senior, and NAV is conserved. | `protection` | `protection/tests/tranches.rs::waterfall_conserves_nav` |
| 11 | **No liquidation on a bad price.** A position healthy at the independent reference is never liquidated. | `perp_engine::engine::is_liquidatable` | `engine.rs` unit tests and the replays (0 false liquidations) |
| 12 | **Reference failover.** While diverging, every price the engine acts on comes from the reference. | `perp_engine::engine::PriceCtx::index` | `engine.rs::failover_to_reference_when_diverging` |

`cargo test --workspace` runs all 100 Rust tests, including the property suites. Trident fuzz targets for invariants 1, 2 and 10 are the next step now that the Solana toolchain builds the programs.

## Threat model

| Threat | Example | Mitigation |
|---|---|---|
| Bad print on the trading feed | One venue prints 35% off for six seconds | Dual-price liquidation (invariant 11), reference failover, confirmation slots |
| Slow feed manipulation | A thin token is pushed over hours | Canary odds rise first, limits tighten with rate caps, Halted is reduce-only |
| Canary manipulation to move limits | Someone buys YES in a thin cell to halt a market | Depth shrinkage, monotone projection, cell weights. One thin cell barely moves the score |
| Canary manipulation to relax limits | Someone sells YES to loosen limits during an attack | Live drift and confidence signals bypass the surface: `score >= 0.85 * live signal`. Loosening is 4x slower than tightening |
| Reference feed failure | Switchboard stops updating | Data gaps settle canaries VOID at 0.50. A stale trading feed forces the score to 1 |
| Settlement manipulation | Settling a window early or with a chosen price | Settlement reads the aggregator's recorded running max, is deterministic and permissionless |
| Keeper failure | Risk updates stop | Anyone can crank. Duty keepers are slashed for lapses. A stale feed halts the market |
| Admin key compromise | Parameters changed to drain the vault | Open item: multisig and timelock (below) |

## Before mainnet

- [ ] Independent audit of all six programs.
- [ ] Trident fuzzing of the solvency, collateralization and waterfall invariants.
- [ ] Upgrade authority and admin keys behind a Squads multisig.
- [ ] Pause guardian with a kill switch per market.
- [ ] Timelock on parameter changes, with every admin action emitted as an event and shown publicly.
- [ ] Bug bounty live.
- [ ] Legal review of the Terms and a geo notice.
