# Technical walkthrough QA report

File: `canary-technical.mp4` with `technical.srt`. Built from `record.mjs` (screen recording in code-server), `vo.json` (voiceover), `edit.py` (cuts, captions and mix) and `code-server-settings.json` (editor look).

## Format (ffprobe)

| Check | Target | Result |
|---|---|---|
| Duration | 2:00 to 3:00 | 2:11.9 (131.9 s) |
| Video | H.264 High, 1920x1080, 30 fps, yuv420p, CRF 16 | H.264 High, 1920x1080, 30/1, yuv420p, CRF 16 |
| Audio | Voiceover only, AAC | AAC LC, 48 kHz stereo, 192 kb/s, no music |
| Fast start | +faststart | moov atom at the front |
| Loudness | -16 LUFS, -1 dBTP max | -16.0 LUFS integrated, -1.4 dBFS true peak |
| Captions | Burned in, bottom 12% (y 950 and below), at least 30 px | 34 px text on a dark box at y 1022 to 1068, longest line 42 characters; also `technical.srt` (38 cues) |
| Edits | Straight cuts only, no zooms | Straight cuts with ffmpeg; no zooms, fades or overlays besides captions |

## Frames every 2 seconds

66 frames sampled with `ffmpeg -vf fps=1/2`.

- **Real footage:** 66 of 66. Every frame is code-server showing repository files, Quick Open or Go to Line during a jump, or the integrated terminal.
- **Popups:** none. Hovers, suggestions, parameter hints, notifications and the welcome page are off. The only overlays are Quick Open and Go to Line while they are used.
- **Editor look:** GitHub Dark High Contrast, font 22, line height 1.6, minimap off, breadcrumbs on, line numbers on, activity bar hidden, terminal font 20.
- **Errors:** none. The status bar shows 0 problems throughout, and the test run ends `148 passed, 0 failed`.
- **Personal data:** none. No keys, wallets or secrets are opened; `.canary`, `.shots` and other local folders are hidden from the Explorer.

## Code on screen matches the brief

Every file:line in `brief.md` was checked against the repository with `sed -n`. All 25 match.

| Shown | Line content |
|---|---|
| `Cargo.toml:3` | `members = [...]` |
| `programs/oracle_aggregator/src/lib.rs:3` | `//! Ingests two independent prices per market:` |
| `programs/oracle_aggregator/src/lib.rs:167` | `let dev = logic::deviation_bps(trading, reference)` |
| `crates/canary-math/src/amm/pmamm.rs:1` | `//! pm-AMM: the uniform AMM ...` |
| `programs/canary/src/lib.rs:227` | `let outcome = book::resolve(max_dev, gap, p.threshold_bps, gap_limit);` |
| `programs/risk_controller/src/lib.rs:117` | `logic::pool_cell(&pool, clock.unix_timestamp)` |
| `programs/risk_controller/src/lib.rs:129` | `let b = feed_risk_score(&surface, &sig, &params)` |
| `programs/risk_controller/src/lib.rs:165` | `emit!(LimitChanged {` |
| `programs/perp_engine/src/lib.rs:1119` | `max_leverage: Fp(l.max_leverage),` |
| `crates/canary-math/src/controller.rs:283` | `// 1. Smooth.` (hysteresis at `:286`) |
| `programs/perp_engine/src/engine.rs:140` | Reference veto doc, `is_liquidatable` at `:144` |
| `crates/canary-math/src/surface.rs:324` | `pub fn feed_risk_score(...)`, `project_monotone` at `:325` |
| `crates/canary-math/src/amm/pmamm.rs:40` | Rounding margin doc, `ROUNDING_MARGIN` at `:44` |
| `crates/canary-math/src/amm/pmamm.rs:364` | `fn round_trip_never_profits() {` |
| `docs/litepaper.md:95` | `## 8. Roadmap` |

## Nothing edited

- code-server opened the repository with `files.readonlyInclude` set to every file, so no file could change on camera.
- `git status` shows no change to any program, crate, app or doc file. The only changes are the new files in `video/technical/` and the shared caption helpers in `video/tools/`.

## Speech

| Check | Target | Result |
|---|---|---|
| WER, final mix vs `technical.srt` (faster-whisper small.en, `video/tools/wer.py`) | under 3% | 0.35% (1 substitution in 283 words: Whisper heard "one" for "Run") |
| Voice | The pitch voice, calm, no tags, about 145 wpm | Matilda (eleven_v4), no audio tags, 143 wpm over the speech (131 to 158 by section) |

## Proof shown on camera

The terminal runs the real test suite live:

```bash
cargo test --workspace 2>&1 | grep "test result" | awk '{p+=$4; f+=$6; print} END {print p " passed, " f " failed"}'
```

Result on screen: `148 passed, 0 failed`.
