# Technical walkthrough brief

Real code in code-server and real terminal output only. Nothing is edited on camera: every file opens read-only (`files.readonlyInclude`), and `git status` is clean before and after recording.

## Main flow (file:line)

| Step | What happens | Where |
|---|---|---|
| 1 | Workspace layout: six Anchor programs, the math crates, the example lender and the simulator | `Cargo.toml:3` |
| 2 | The oracle aggregator keeps two prices per market. Pyth is the trading feed and never a reference source | `programs/oracle_aggregator/src/lib.rs:3` and `:12` |
| 3 | Each update records trading, reference and their deviation | `programs/oracle_aggregator/src/lib.rs:165` and `:167` |
| 4 | Signals are fully collateralized outcome contracts priced by a pm-AMM (closed-form invariant) | `crates/canary-math/src/amm/pmamm.rs:1` |
| 5 | A Signal settles from the recorded deviation window, never from the feed it watches | `programs/canary/src/lib.rs:218` and `:227` |
| 6 | The risk controller reads each Signal pool's price and depth | `programs/risk_controller/src/lib.rs:93` and `:117` |
| 7 | It scores the surface and steps the controller | `programs/risk_controller/src/lib.rs:129` and `:132` |
| 8 | Every limit change is emitted as an event (the Reflexes on the Risk Feed) | `programs/risk_controller/src/lib.rs:165` |
| 9 | The perp engine loads those limits for every order and liquidation | `programs/perp_engine/src/lib.rs:1110` and `:1119` |

## Key decisions

1. **Smoothing and hysteresis before any limit moves.** An EMA, then entry and exit levels with confirmations, so a single spike cannot whipsaw traders. `crates/canary-math/src/controller.rs:283` and `:286`.
2. **The reference price has a veto on liquidation.** A position healthy at the reference is never liquidated, whatever the trading feed prints. `programs/perp_engine/src/engine.rs:140` and `:144`.
3. **A manipulation-resistant score.** It reads a monotone projection of the odds, weighted by depth, so one thin, mispriced Signal cannot move it. `crates/canary-math/src/surface.rs:324` and `:325`.

## Hardest problem

Running the pm-AMM in fixed point on chain. The normal CDF is accurate to about 1e-12 per evaluation, but scaled by pool liquidity that noise could make a buy and sell round trip profitable. A rounding margin charged on buys and withheld on sells closes it (`crates/canary-math/src/amm/pmamm.rs:40` and `:44`), and a test proves a round trip never profits (`crates/canary-math/src/amm/pmamm.rs:364`).

## Proof commands

```bash
cargo test --workspace 2>&1 | grep "test result" | awk '{p+=$4; f+=$6; print} END {print p " passed, " f " failed"}'
```

Expected: `148 passed, 0 failed`. The single test behind the hardest problem:

```bash
cargo test -p canary-math round_trip_never_profits
```

## Next

The litepaper roadmap (`docs/litepaper.md:95`): a keyed RPC so the hosted keeper runs around the clock, then hardening, mainnet beta and more markets.
