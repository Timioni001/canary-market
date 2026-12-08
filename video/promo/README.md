# Canary promo

A 13.5 second square motion piece (1080x1080, 60 fps) on a white background. Browser pill, amber chrome band and bloom, Ask Instinct chip, kinetic type with a rolling ticker, Reading Signals, real app cards, then the end card.

| Step | Command | Output |
|---|---|---|
| Sound effects (ElevenLabs, eleven_text_to_sound_v3) | `python3 sfx.py` | `sfx/*.mp3` |
| Picture (Remotion) | `cd remotion && npx remotion render Promo out/promo-silent.mp4 --codec=h264 --crf=16 --muted` | `remotion/out/promo-silent.mp4` |
| Music bed and effect placement | `python3 mix.py` | `work/promo-mix.wav` |
| Master and mux (-16 LUFS, -1.5 dBTP) | `./master.sh` | `canary-promo.mp4` |

The music bed is synthesized in `mix.py` at 94 BPM: sub bass, ticks, FM plucks and pads, a breakdown before the drop at 3.15 s and a held chord under the outro bell. Cue times in `mix.py` match the scene times in `remotion/src/Promo.tsx`.

The app cards in `remotion/public/assets` are light-theme crops of the live devnet app.
