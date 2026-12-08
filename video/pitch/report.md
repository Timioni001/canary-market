# Pitch video QA report

File: `canary-pitch.mp4` with `pitch.srt`. Built from `record.mjs` (scenes), `vo.json` (voiceover), `edit/build.py` (edit list and captions), `edit/music.py` (music bed) and `remotion/` (composition).

## Format (ffprobe)

| Check | Target | Result |
|---|---|---|
| Duration | 2:30 to 2:57 | 2:39.5 (159.5 s) |
| Video | H.264 High, 1920x1080, 30 fps, yuv420p, CRF 18 | H.264 High, 1920x1080, 30/1, yuv420p, CRF 18 |
| Audio | AAC 192k | AAC LC, 48 kHz stereo, 192 kb/s |
| Fast start | +faststart | moov atom at the front |
| Loudness | -16 LUFS, -1 dBTP max | -16.0 LUFS integrated, -1.3 dBFS true peak |
| Music | -28 dB bed under the voice | Synthesized pad normalized to -28 LUFS before the mix |
| Captions | Burned in, bottom 15%, dark bar, at most 2 x 42, at least 32 px | Burned in at y 918 and below on a 72% black bar, 40 px, longest line 42 characters; also `pitch.srt` (46 cues) |

## Frames every 2 seconds

80 frames sampled with `ffmpeg -vf fps=1/2`.

- **Real footage:** 76 of 80 frames (95%). By time, 153.1 of 159.5 s (96%) is screen recording of the live product. The rest is the three brand cards: title 1.3 s, name 1.5 s, end 3.6 s.
- **Spinners or loading:** none visible. Page loads are cut; the faucet's Turnstile check shows for under 1 s.
- **Errors:** none. The faucet and the trade both returned success toasts on devnet ("$10,000.00 test USDC and 0.05 SOL sent", "Long sent on devnet $500 SOL-PERP").
- **Personal data:** none. The only address on screen is the fresh devnet demo wallet created for this recording.

## Speech

| Check | Target | Result |
|---|---|---|
| WER, final mix vs `pitch.srt` (faster-whisper small.en, `video/tools/wer.py`) | under 3% | 0.00% (0 errors in 340 words) |
| Voice | eleven_v4, shortlist of 3, lowest WER, pace near 155 wpm | Matilda, picked over Daniel and Eric |

## Editing rules

| Rule | Result |
|---|---|
| Zooms at most 1.8x over 300 to 400 ms | Max 1.8x, every move eased over 350 ms |
| Cursor highlight and click ripple | Amber halo as the pointer lands on each logged click, then a ripple |
| Callouts at most 6 words | Longest is 5 words |
| Name card at most 1.5 s | 1.5 s |
| No stock footage or mocked UI | All footage is the production build against live devnet data (localhost:4175, local indexer reading devnet) |
| Brand colors and fonts | Outfit and Geist, monochrome with the Canary amber; cards use the app's grain gradient, halftone and ASCII treatments with the Canary mark |

## Real devnet actions shown

- Demo wallet connected through Wallet Standard, signing in Node with a fresh key.
- Faucet drip from the real API (test USDC and SOL).
- The price chart beside the ticket: the trading feed against the independent reference, read with the crosshair.
- A $500 SOL-PERP long sent on devnet.
