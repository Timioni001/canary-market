# Technical walkthrough script

Length 2:11.9 (target 2:00 to 3:00). Voice: Matilda (ElevenLabs eleven_v4), the same voice as the pitch, calm and with no tags, at 143 words per minute over the speech. Every frame is real code in code-server or real terminal output. Nothing is edited on camera.

| # | Section | Time | Footage (file:line) | Voiceover (as spoken) |
|---|---|---|---|---|
| 1 | REPO ROOT | 0:00.0 to 0:19.6 | Explorer with `programs` and `crates` expanded, `Cargo.toml:3` (workspace members). | This is the Canary repository, the code behind a perpetuals exchange on Solana with a built in brain called Instinct. The workspace holds six Anchor programs, a shared math crate, and a zero knowledge verifier. The keeper, the indexer, and the app sit beside them. |
| 2 | MAIN FLOW | 0:19.6 to 1:01.6 | `programs/oracle_aggregator/src/lib.rs:3` and `:167`, `crates/canary-math/src/amm/pmamm.rs:1`, `programs/canary/src/lib.rs:227`, `programs/risk_controller/src/lib.rs:117`, `:129` and `:165`, `programs/perp_engine/src/lib.rs:1119`. | Here is the main flow. The oracle aggregator stores two prices for every market: the Pyth trading feed, and an independent reference. Pyth is never a reference source. The gap between them is the deviation. Signals are fully collateralized outcome contracts, priced by a pm-AMM. Each one settles from that recorded deviation, not from the feed it watches. The risk controller reads every Signal pool, scores the odds and their depth, and steps the controller. Each limit it moves is emitted as an event. The perp engine loads those limits on every order and every liquidation. |
| 3 | KEY DECISIONS | 1:01.6 to 1:29.7 | `crates/canary-math/src/controller.rs:283`, `programs/perp_engine/src/engine.rs:140`, `crates/canary-math/src/surface.rs:324`. | Three decisions shape it. First, the controller smooths the score and adds hysteresis, so one spike cannot whipsaw traders. Second, a position that is healthy at the reference price is never liquidated, whatever the trading feed prints. Third, the score works on a monotone projection of the odds, weighted by depth, so one thin, mispriced Signal cannot move it. |
| 4 | HARDEST PROBLEM | 1:29.7 to 1:51.3 | `crates/canary-math/src/amm/pmamm.rs:40` (ROUNDING_MARGIN), then `:364` (`round_trip_never_profits`). | The hardest problem was running the pm-AMM in fixed point. The normal curve is accurate to about one part in a trillion, but scaled by liquidity, that noise could make a buy and sell round trip profitable. A small rounding margin closes the gap, and this test proves a round trip never profits. |
| 5 | PROOF | 1:51.3 to 2:01.5 | Integrated terminal, maximized. The command is typed and run live; the output ends `148 passed, 0 failed`. | Now the proof. Run cargo test across the workspace. One hundred forty eight Rust tests pass, with zero failures. |
| 6 | NEXT | 2:01.5 to 2:11.9 | `docs/litepaper.md:95` (Roadmap). | Next comes a keyed RPC, so the hosted keeper runs around the clock. Then mainnet, and more markets. Thanks for watching. |

The proof command:

```bash
cargo test --workspace 2>&1 | grep "test result" | awk '{p+=$4; f+=$6; print} END {print p " passed, " f " failed"}'
```

## Captions

Captions follow the voiceover word for word in written form ("148", "pm-AMM"). Two lines at most, 42 characters per line. They are burned in and also shipped as `technical.srt` (38 cues).

## How it was made

1. `code-server-settings.json` sets the look (GitHub Dark High Contrast, font 22, line height 1.6, minimap off, breadcrumbs and line numbers on, activity bar hidden, terminal font 20) and makes every file read-only.
2. `record.mjs` drives code-server with the keyboard only: Quick Open (Ctrl+P) to each file, then Go to Line (Ctrl+G). It records 1920x1080 frames and logs every navigation.
3. `edit.py` cuts each shot so the code lands just before the words about it. Straight cuts, voiceover only, burned-in captions, CRF 16.
