# Canary promo

A 13.5 second square motion piece (1080x1080, 60 fps) on a white background. Browser pill, amber chrome band and bloom, Ask Instinct chip, kinetic type with a rolling ticker, Reading Signals, real app cards, then the end card.

| Step | Command | Output |
|---|---|---|
| Sound effects (ElevenLabs, eleven_text_to_sound_v3) | `python3 sfx.py` | `sfx/*.mp3` |
| Picture (Remotion) | `cd remotion && npx remotion render Promo out/promo-silent.mp4 --codec=h264 --crf=16 --muted` | `remotion/out/promo-silent.mp4` |
| Music and sound design (`pip install pedalboard numpy`) | `python3 mix.py` | `work/promo-mix.wav` |
| Master and mux (-16 LUFS, -1.5 dBTP) | `./master.sh` | `canary-promo.mp4` |

## Sound sources

| Source | License | Used for |
|---|---|---|
| SND UI sounds (`snd-lib` on npm, by Dentsu), `samples/snd` | Free for commercial and non-commercial use; package MIT | Taps, clicks, typing, swipes, transitions, progress loop |
| Sonic Pi samples, `samples/sonicpi` | CC0 (from freesound.org) | Kick, hats, snaps, 808 boom, swell, swooshes, glass textures, chimes |
| ElevenLabs sound effects, `sfx/` | Generated on the Canary account | Riser, drop impact, outro bell |
| Spotify `pedalboard` | GPL-3.0, used as a tool only | Reverb, chorus, delay, compression, EQ, saturation |

The bed is produced in `mix.py` at 94 BPM: sub bass with saturation, a supersaw pad through chorus and reverb, an FM pluck arp with a dotted delay, sampled drums with side chain. It drops out 0.6 s before the chrome bloom, hits on 3.12 s and closes on an open A major chord under the end card. Cue times match the scene times in `remotion/src/Promo.tsx`.

The app cards in `remotion/public/assets` are light-theme crops of the live devnet app.
