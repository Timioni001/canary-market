"""Sound for the Canary promo.

Open source sound libraries, produced with Spotify's pedalboard effects:
- SND UI sounds (snd-lib, Dentsu, free for commercial use): taps, typing,
  swipes and transitions, in samples/snd.
- Sonic Pi samples (CC0, from freesound.org): drums, cinematic boom,
  swooshes, glass textures and chimes, in samples/sonicpi.
- ElevenLabs effects from sfx.py: the riser and the outro bell.
- Synthesized parts (sub bass, pad, plucks) shaped with pedalboard reverb,
  chorus, delay, compression and side chain.

Cue times match remotion/src/Promo.tsx. Writes work/promo-mix.wav; master.sh
then limits, normalizes to -16 LUFS and muxes.
"""
import subprocess
from pathlib import Path

import numpy as np
from pedalboard import Chorus, Compressor, Delay, Distortion, HighpassFilter, HighShelfFilter, LowpassFilter, PeakFilter, Pedalboard, Reverb

HERE = Path(__file__).resolve().parent
SR = 48000
DUR = 13.5
N = int(DUR * SR)
BPM = 94
BEAT = 60 / BPM
DROP = 3.12  # the chrome bloom
GRID = DROP - 4 * BEAT  # downbeat of the bar before the drop
OUT_AT = 10.42  # blur out to the end card
rng = np.random.default_rng(11)


def db(x):
    return 10 ** (x / 20)


def zeros():
    return np.zeros((2, N), dtype=np.float32)


def load(path):
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(path), "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).T.copy()
    return x / (np.abs(x).max() + 1e-9)


_cache = {}


def smp(name):
    """snd/01_tap_01, sonicpi/bd_haus or sfx/riser."""
    if name not in _cache:
        lib, n = name.split("/")
        ext = {"snd": "wav", "sonicpi": "flac", "sfx": "mp3"}[lib]
        base = HERE / ("sfx" if lib == "sfx" else f"samples/{lib}")
        _cache[name] = load(base / f"{n}.{ext}")
    return _cache[name]


def place(bus, sig, t, gain_db=0.0, pan=0.0, cut=None, rate=1.0):
    if sig.ndim == 1:
        sig = np.stack([sig, sig])
    if rate != 1.0:
        idx = np.arange(0, sig.shape[1] - 1, rate)
        sig = np.stack([np.interp(idx, np.arange(sig.shape[1]), c) for c in sig])
    if cut:
        m = int(cut * SR)
        sig = sig[:, :m].copy()
        f = min(sig.shape[1], int(0.05 * SR))
        sig[:, -f:] *= np.linspace(1, 0, f)
    i = int(round(t * SR))
    if i >= N:
        return
    if i < 0:
        sig, i = sig[:, -i:], 0
    sig = sig[:, : N - i]
    l, r = np.cos((pan + 1) * np.pi / 4) * 1.4142, np.sin((pan + 1) * np.pi / 4) * 1.4142
    bus[0, i : i + sig.shape[1]] += sig[0] * l * db(gain_db)
    bus[1, i : i + sig.shape[1]] += sig[1] * r * db(gain_db)


def fx(bus, *plugins):
    return Pedalboard(list(plugins))(bus, SR)


def hz(note):
    return 440 * 2 ** ((note - 69) / 12)


def adsr(n, a, d, s, r):
    t = np.arange(n) / SR
    e = np.full(n, s, dtype=np.float64)
    e[t < a] = t[t < a] / a
    m = (t >= a) & (t < a + d)
    e[m] = 1 - (1 - s) * (t[m] - a) / d
    tail = t > n / SR - r
    e[tail] *= (n / SR - t[tail]) / r
    return e


# ---------- synth voices ----------

def supersaw(note, dur, voices=7, spread=0.18):
    n = int(dur * SR)
    t = np.arange(n) / SR
    x = np.zeros((2, n))
    for v in range(voices):
        det = (v - (voices - 1) / 2) / ((voices - 1) / 2) * spread
        f = hz(note + det)
        ph = rng.uniform(0, 1)
        saw = 2 * ((f * t + ph) % 1) - 1
        pan = (v / (voices - 1)) * 2 - 1
        x[0] += saw * np.cos((pan + 1) * np.pi / 4)
        x[1] += saw * np.sin((pan + 1) * np.pi / 4)
    return x / voices


def pad_chord(notes, dur, a=0.5, r=0.8):
    x = sum(supersaw(n, dur) for n in notes) / len(notes)
    return x * adsr(x.shape[1], a, 0.4, 0.8, r)


def pluck(note, dur=0.5, bright=2.5):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = hz(note)
    idx = bright * np.exp(-t * 22)
    x = np.sin(2 * np.pi * f * t + idx * np.sin(2 * np.pi * f * 3.01 * t)) * np.exp(-t * 8)
    x += 0.3 * np.sin(2 * np.pi * f * 2 * t) * np.exp(-t * 14)
    return x * adsr(n, 0.001, 0, 1, 0.03)


def sub(note, dur):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = hz(note)
    return np.sin(2 * np.pi * f * t) * adsr(n, 0.01, 0.1, 0.9, 0.08)


# ---------- arrangement ----------

CHORDS = [(45, [57, 64, 68, 71]), (42, [54, 61, 64, 69]), (38, [50, 57, 62, 66]), (40, [52, 59, 64, 68])]  # Amaj9, F#m11, D6/9, E
ARP = [76, 80, 83, 85, 88, 85, 83, 80]


def bars():
    t, b = GRID - 4 * BEAT * 2, 0
    while t < DUR:
        yield b, t
        t += 4 * BEAT
        b += 1


def music():
    drums, bass, pads, plucks, kicks = zeros(), zeros(), zeros(), zeros(), []
    for b, t0 in bars():
        root, chord = CHORDS[b % 4]
        bar = 4 * BEAT
        intro = t0 + bar <= DROP - 0.62 + 1e-6
        main = DROP - 0.01 <= t0 < OUT_AT
        if t0 + bar < 0:
            continue
        if intro or main:
            place(pads, pad_chord(chord, bar + 0.05), t0, -14 if intro else -10)
        for s in range(16):  # sixteenths
            ts = t0 + s * BEAT / 4
            if ts < 0 or ts >= OUT_AT or DROP - 0.62 < ts < DROP - 0.005:
                continue
            post = ts >= DROP - 0.005
            beat, eighth = s % 4 == 0, s % 2 == 0
            # Hats: closed on eighths, ghost sixteenths after the drop.
            if eighth:
                place(drums, smp("sonicpi/hat_tap"), ts, -14 if not beat else -19, pan=0.25)
            elif post:
                place(drums, smp("sonicpi/hat_gem"), ts, -27, pan=-0.3)
            if post and beat:
                place(drums, smp("sonicpi/bd_haus"), ts, -2)
                kicks.append(ts)
                place(bass, sub(root - 12, BEAT * 0.92), ts, -6)
            if post and s in (4, 12):
                place(drums, smp("sonicpi/perc_snap"), ts, -12, pan=0.1)
                place(drums, smp("sonicpi/sn_dolf"), ts, -20)
            if intro and beat:
                place(bass, sub(root - 12, BEAT * 0.9), ts, -14)
            # Arp plucks on eighths.
            if eighth and ts >= 0.3:
                place(plucks, pluck(ARP[(s // 2) % 8] - (0 if b % 2 == 0 else 2)), ts, -14 if post else -12, pan=0.35 if s % 4 else -0.35)
    # Outro: an open Amaj9 under the end card.
    place(pads, pad_chord([57, 64, 68, 71, 76], 3.1, a=0.25, r=1.6), OUT_AT, -9)
    place(bass, sub(33, 2.6), OUT_AT + 0.05, -9)
    for k, n in enumerate([88, 83, 80, 76]):
        place(plucks, pluck(n, 1.2, 1.5), 10.86 + k * BEAT / 2, -15, pan=0.4 * (-1) ** k)

    # Effects per bus.
    pads = fx(pads, HighpassFilter(140), LowpassFilter(3200), Chorus(rate_hz=0.4, depth=0.35, centre_delay_ms=9, mix=0.5), Reverb(room_size=0.85, damping=0.4, wet_level=0.45, dry_level=0.6, width=1.0))
    plucks = fx(plucks, HighpassFilter(300), Delay(delay_seconds=BEAT * 0.75, feedback=0.38, mix=0.3), Reverb(room_size=0.7, damping=0.5, wet_level=0.35, dry_level=0.75))
    bass = fx(bass, Distortion(drive_db=9), LowpassFilter(260), Compressor(threshold_db=-18, ratio=3, attack_ms=5, release_ms=120))
    drums = fx(drums, HighpassFilter(30), Compressor(threshold_db=-16, ratio=3, attack_ms=8, release_ms=90), HighShelfFilter(8000, 2.0), Reverb(room_size=0.25, wet_level=0.1, dry_level=0.95))

    # Side chain: pads, plucks and bass duck under every kick.
    duck = np.ones(N)
    for k in kicks:
        i = int(k * SR)
        m = min(N - i, int(0.3 * SR))
        duck[i : i + m] *= 1 - 0.55 * np.exp(-np.arange(m) / SR * 11)
    pads *= duck
    plucks *= 0.5 + 0.5 * duck
    bass *= 0.4 + 0.6 * duck
    # Tilt toward the reference: warmer low mids, softer upper mids.
    return fx((drums + bass + pads + plucks).astype(np.float32), PeakFilter(180, 5.0, 0.9), PeakFilter(1500, -4.5, 0.6), PeakFilter(3500, -2.0, 0.8))


def reverse_swell(t_end, dur=1.6):
    """Reverse reverb riser: an A chord into a long reverb, flipped."""
    stab = zeros()[:, : int(3.5 * SR)]
    ch = pad_chord([57, 64, 69, 73, 76], 0.25, a=0.005, r=0.1) + 0.6 * np.stack([pluck(81, 0.25)] * 2)
    stab[:, : ch.shape[1]] += ch
    wet = Pedalboard([Reverb(room_size=0.95, damping=0.3, wet_level=1.0, dry_level=0.0, width=1.0), HighpassFilter(250)])(stab.astype(np.float32), SR)
    rev = wet[:, ::-1][:, -int(dur * SR) :]
    rev = rev * np.linspace(0, 1, rev.shape[1]) ** 1.5
    return rev / (np.abs(rev).max() + 1e-9), t_end - dur


def effects():
    bus = zeros()
    S = lambda n: smp(f"snd/{n}")  # noqa: E731
    P = lambda n: smp(f"sonicpi/{n}")  # noqa: E731
    # Scene A: the browser pill builds, one tap per piece.
    for k, t in enumerate([0.15, 0.30, 0.45, 0.60, 0.75]):
        place(bus, S(f"01_tap_0{k + 1}"), t, -6, pan=(-0.4 + 0.2 * k))
    place(bus, S("01_select"), 1.2, -5)  # cursor dot drops in
    place(bus, P("elec_plip"), 1.22, -20, rate=1.5)
    place(bus, S("01_button"), 1.96, -4)  # click
    place(bus, S("01_transition_up"), 2.0, -6)  # bar expands
    # Keystrokes: "Every market" at 32 cps from 2.3, " has a canary" at 52 cps from 2.84.
    for i in range(12):
        place(bus, S(f"01_type_0{1 + i % 5}"), 2.3 + i / 32 + (i % 2) * 0.004, -11 if i % 2 else -8, pan=0.15 * ((i % 3) - 1))
    for i in range(0, 13, 2):
        place(bus, S(f"01_type_0{1 + i % 5}"), 2.84 + i / 52, -9, pan=0.15 * ((i % 3) - 1))
    # Breakdown into the drop.
    if MUSIC:
        rev, t0 = reverse_swell(DROP)
        place(bus, rev, t0, -15)
    place(bus, smp("sfx/riser"), DROP - 1.95, -20)
    place(bus, P("misc_cineboom"), DROP - 1.72, -13, cut=1.76)  # a slow swell that peaks on the drop
    place(bus, smp("sfx/impact"), DROP - 0.01, 0)
    place(bus, P("bd_808"), DROP, -3, rate=0.8)
    place(bus, P("perc_swash"), DROP, -8)
    place(bus, P("ambi_glass_rub"), DROP + 0.1, -16, cut=1.4)
    # Bloom contracts into the chip, chip to tile, tile out.
    place(bus, P("ambi_swoosh"), 3.62, -12, cut=0.8, rate=1.2)
    place(bus, S("01_notification"), 4.05, -8)
    place(bus, P("elec_chime"), 4.07, -20)
    place(bus, S("01_toggle_off"), 4.45, -8)
    place(bus, S("01_transition_down"), 4.76, -9)
    # Kinetic words.
    place(bus, S("03_tap_02"), 5.0, -10)
    place(bus, P("perc_swoosh"), 5.38, -9, rate=0.9)
    place(bus, S("01_swipe_03"), 5.5, -10, pan=-0.3)
    for k, t in enumerate([6.25, 6.33, 6.62, 6.70, 6.78]):
        place(bus, S(f"03_tap_0{k + 1}"), t, -14, pan=-0.3 + 0.15 * k)
    place(bus, S("01_select"), 6.5, -8)  # ticker chip
    place(bus, P("elec_blip"), 6.86, -16, rate=1.2)  # rolls
    place(bus, S("01_tap_03"), 6.86, -8)
    place(bus, P("elec_blip2"), 7.2, -16)
    place(bus, S("01_tap_04"), 7.2, -8)
    # Reading Signals.
    place(bus, S("01_swipe_02"), 7.42, -9)
    place(bus, S("01_progress_loop"), 7.58, -16, cut=0.72)
    place(bus, S("01_toggle_on"), 8.3, -9)
    # Cards land.
    for k, t in enumerate([8.5, 9.0, 9.5, 10.0]):
        place(bus, S(f"01_swipe_0{k + 1}"), t - 0.03, -9, pan=0.3)
        place(bus, P("bd_808"), t + 0.12, -22)
        place(bus, S(f"01_tap_0{k + 1}"), t + 0.14, -12)
    # Blur out and end card.
    place(bus, P("ambi_dark_woosh"), 10.25, -13, cut=1.0)
    place(bus, smp("sfx/outro"), 10.84, -13)
    place(bus, P("elec_bell"), 10.88, -21)
    place(bus, S("01_celebration"), 11.55, -16)  # the bird mark
    place(bus, P("ambi_glass_hum"), 11.0, -26, cut=2.5)
    return fx(bus, HighpassFilter(40), Reverb(room_size=0.45, damping=0.5, wet_level=0.14, dry_level=0.95, width=1.0))


MUSIC = False  # the bed is off: the promo plays sound design only


def main():
    if not MUSIC:
        mix = fx(effects().astype(np.float32), Compressor(threshold_db=-16, ratio=2, attack_ms=10, release_ms=120)) * db(-3)
        return write(mix)
    m = music()
    # The blur out: sweep the music down to a muffled low pass, then let the
    # outro stand alone.
    low = fx(m.copy(), LowpassFilter(450))
    w = np.clip((np.arange(N) / SR - (OUT_AT - 0.35)) / 0.4, 0, 1)
    pre_outro = np.arange(N) / SR < OUT_AT
    w = np.where(pre_outro, w, 0)
    m = m * (1 - w) + low * w
    # The breakdown: the bed falls away for the last 0.6 s before the drop.
    tt = np.arange(N) / SR
    gate = 1 - 0.92 * np.clip((tt - (DROP - 0.7)) / 0.12, 0, 1) * (tt < DROP - 0.004)
    m = m * gate
    mix = (m * db(-4) + effects() * db(-2)) * db(-7)
    mix = fx(mix.astype(np.float32), PeakFilter(2500, -1.0, 0.7), Compressor(threshold_db=-14, ratio=2, attack_ms=20, release_ms=150))
    write(mix)


def write(mix):
    f = int(1.0 * SR)
    mix[:, -f:] *= np.linspace(1, 0, f) ** 2
    out = HERE / "work"
    out.mkdir(exist_ok=True)
    path = out / "promo-mix.wav"
    pcm = np.clip(mix.T, -1, 1).astype(np.float32)
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "2", "-i", "-", "-c:a", "pcm_f32le", str(path)], input=pcm.tobytes(), check=True)
    print("peak", round(20 * np.log10(np.abs(mix).max()), 2), "dBFS ->", path)


if __name__ == "__main__":
    main()
