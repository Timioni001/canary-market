"""Sound for the Canary promo: a synthesized 94 BPM bed plus the ElevenLabs
effects from sfx.py, placed on the scene events in remotion/src/Promo.tsx.

Writes work/promo-mix.wav (48 kHz stereo float). master.sh then limits,
normalizes to -16 LUFS and muxes it with the silent render.
"""
import subprocess
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
SR = 48000
DUR = 13.5
N = int(DUR * SR)
BEAT = 60 / 94
DROP = 3.15  # the chrome bloom
GRID = DROP - 4 * BEAT  # first downbeat, so the drop lands on a bar
rng = np.random.default_rng(7)


def db(x):
    return 10 ** (x / 20)


def env_adsr(n, a, d, s, r):
    """Attack, decay, sustain level, release, in seconds; total n samples."""
    t = np.arange(n) / SR
    e = np.ones(n) * s
    e = np.where(t < a, t / max(a, 1e-4), e)
    dm = (t >= a) & (t < a + d)
    e[dm] = 1 - (1 - s) * (t[dm] - a) / max(d, 1e-4)
    rel = t > (n / SR - r)
    e[rel] *= np.clip((n / SR - t[rel]) / max(r, 1e-4), 0, 1)
    return e


def lowpass(x, fc):
    """One-pole low pass, run twice for 12 dB per octave."""
    a = np.exp(-2 * np.pi * fc / SR)
    for _ in range(2):
        y = np.empty_like(x)
        acc = 0.0
        for i in range(len(x)):
            acc = (1 - a) * x[i] + a * acc
            y[i] = acc
        x = y
    return x


def place(buf, sig, t, gain=1.0, pan=0.0):
    i = int(t * SR)
    if i >= N:
        return
    sig = sig[: N - i]
    if sig.ndim == 1:
        l, r = np.cos((pan + 1) * np.pi / 4), np.sin((pan + 1) * np.pi / 4)
        sig = np.stack([sig * l * 1.414, sig * r * 1.414], axis=1)
    buf[i : i + len(sig)] += sig * gain


def hz(note):
    return 440 * 2 ** ((note - 69) / 12)


# ---------- instruments ----------

def kick(level=1.0):
    n = int(0.45 * SR)
    t = np.arange(n) / SR
    f = 46 + 110 * np.exp(-t * 38)
    ph = 2 * np.pi * np.cumsum(f) / SR
    return np.sin(ph) * np.exp(-t * 7.5) * level


def tick(level=1.0, bright=1.0):
    n = int(0.05 * SR)
    t = np.arange(n) / SR
    x = rng.standard_normal(n)
    x = np.diff(np.concatenate([[0], x]))  # crude high pass
    return x * np.exp(-t * (110 / bright)) * level * 0.25


def pluck(note, level=1.0, dur=0.42):
    """FM pluck: a bright glassy attack that settles to a sine."""
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = hz(note)
    idx = 2.2 * np.exp(-t * 18)
    x = np.sin(2 * np.pi * f * t + idx * np.sin(2 * np.pi * f * 2 * t))
    return x * np.exp(-t * 9) * env_adsr(n, 0.002, 0, 1, 0.02) * level


def sub(note, dur, level=1.0):
    n = int(dur * SR)
    t = np.arange(n) / SR
    f = hz(note)
    x = np.sin(2 * np.pi * f * t) + 0.18 * np.sin(2 * np.pi * 2 * f * t)
    return x * env_adsr(n, 0.04, 0.2, 0.8, 0.15) * level


def pad(notes, dur, level=1.0, bright=1200):
    n = int(dur * SR)
    t = np.arange(n) / SR
    x = np.zeros(n)
    for k, note in enumerate(notes):
        for det in (-0.07, 0.0, 0.08):
            f = hz(note + det)
            ph = rng.uniform(0, 2 * np.pi)
            # A soft saw from five harmonics.
            for h in range(1, 6):
                x += np.sin(2 * np.pi * f * h * t + ph * h) / (h * 1.6)
    x = lowpass(x / (len(notes) * 6), bright)
    return x * env_adsr(n, 0.35, 0.3, 0.85, 0.6) * level


# ---------- the bed ----------

def bed():
    out = np.zeros((N, 2))
    # Chords per bar from the first downbeat: A, F#m, D, E (in A major).
    bars = [(45, [57, 61, 64, 68]), (42, [54, 57, 61, 64]), (38, [50, 54, 57, 62]), (40, [52, 56, 59, 64])]
    bar = 4 * BEAT
    melody = [81, 0, 76, 78, 0, 81, 83, 0, 76, 0, 78, 81, 0, 83, 85, 0]  # eighths, 0 = rest
    t = GRID - bar
    b = 0
    while t < DUR:
        root, chord = bars[b % 4]
        pre = t + bar <= DROP - 0.6  # intro
        post = t >= DROP - 0.01 and t < 10.4
        if t + bar > 0:
            if post:
                place(out, sub(root - 12, bar, 0.55), max(t, 0))
                place(out, pad(chord, bar + 0.4, 0.16, 1600), max(t, 0), pan=0.0)
            elif pre:
                place(out, pad(chord, bar + 0.4, 0.2, 900), max(t, 0))
                place(out, sub(root - 12, bar, 0.28), max(t, 0))
        for e in range(8):
            te = t + e * BEAT / 2
            if te < 0 or te >= DUR:
                continue
            # The breakdown: near silence just before the drop.
            if DROP - 0.62 < te < DROP - 0.01:
                continue
            if te >= 10.42:
                continue
            on_beat = e % 2 == 0
            level = 1.0 if te >= DROP else 0.85
            place(out, tick(level * (0.5 if on_beat else 0.9)), te, pan=0.35 if on_beat else -0.35)
            if te >= DROP and on_beat:
                place(out, kick(0.8 if e % 4 == 0 else 0.55), te)
            m = melody[(b * 8 + e) % len(melody)]
            if m and te >= 0.3:
                place(out, pluck(m, 0.16 if te >= DROP else 0.2), te, pan=0.25 if e % 4 else -0.25)
        t += bar
        b += 1
    # The outro: a held A major chord under the bell.
    place(out, pad([57, 61, 64, 69, 76], 3.1, 0.22, 2000), 10.42)
    place(out, sub(33, 2.9, 0.45), 10.5)
    # Gentle side chain: duck the bed a little under each kick after the drop.
    duck = np.ones(N)
    k = DROP
    while k < 10.4:
        i = int(k * SR)
        m = min(N - i, int(0.25 * SR))
        duck[i : i + m] *= 1 - 0.35 * np.exp(-np.arange(m) / SR * 14)
        k += BEAT
    out[:, 0] *= duck
    out[:, 1] *= duck
    # Tail fade.
    f = int(1.2 * SR)
    out[-f:] *= np.linspace(1, 0, f)[:, None] ** 2
    return out


# ---------- effects ----------

def load(name):
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(HERE / "sfx" / f"{name}.mp3"), "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"], capture_output=True, check=True).stdout
    x = np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).astype(np.float64)
    return x / (np.abs(x).max() + 1e-9)  # peak normalized; cue gains set the level


# (time, effect, gain dB, max seconds). Times match Promo.tsx.
CUES = [
    (0.15, "tick", -20, None), (0.30, "tick", -22, None), (0.45, "tick", -22, None), (0.60, "tick", -22, None), (0.75, "tick", -20, None),
    (1.18, "swish", -24, 0.5), (1.24, "tick", -17, None), (1.96, "tick", -15, None),
    (1.15, "riser", -13, None),
    (2.28, "typing", -16, 0.42), (2.84, "typing", -16, 0.28),
    (3.10, "impact", -4, None),
    (3.74, "swish", -14, None), (4.05, "chime", -17, None), (4.45, "tick", -16, None),
    (5.00, "tick", -17, None), (5.40, "swish", -11, None),
    (6.25, "tick", -21, None), (6.50, "tick", -17, None), (6.86, "tick", -15, None), (7.20, "tick", -15, None),
    (7.40, "swish", -17, None), (7.55, "scan", -17, 0.75),
    (8.50, "card", -12, None), (9.00, "card", -12, None), (9.50, "card", -12, None), (10.00, "card", -12, None),
    (10.40, "swish", -12, None), (10.84, "outro", -9, None), (11.55, "chime", -22, None),
]


def main():
    mix = bed() * db(-9)
    cache = {}
    for t, name, g, cut in CUES:
        x = cache.setdefault(name, load(name))
        if cut:
            m = int(cut * SR)
            x = x[:m].copy()
            fade = min(m, int(0.06 * SR))
            x[-fade:] *= np.linspace(1, 0, fade)[:, None]
        place(mix, x, t, db(g))
    out = HERE / "work"
    out.mkdir(exist_ok=True)
    path = out / "promo-mix.wav"
    pcm = np.clip(mix, -1, 1).astype(np.float32)
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "2", "-i", "-", "-c:a", "pcm_f32le", str(path)], input=pcm.tobytes(), check=True)
    print("peak", round(20 * np.log10(np.abs(mix).max()), 2), "dBFS ->", path)


if __name__ == "__main__":
    main()
