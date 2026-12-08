"""Synthesizes the pitch music bed: a slow ambient pad (A minor, F, C, G),
our own synthesis, no samples. Writes a 48 kHz stereo WAV."""
import sys
import wave
import numpy as np

SR = 48000
dur = float(sys.argv[2]) if len(sys.argv) > 2 else 154.0
out = sys.argv[1]
t = np.arange(int(SR * dur)) / SR
CHORDS = [[110.0, 164.81, 220.0, 261.63], [87.31, 130.81, 174.61, 220.0], [130.81, 196.0, 261.63, 329.63], [98.0, 146.83, 196.0, 246.94]]
BAR = 8.0
L = np.zeros_like(t); R = np.zeros_like(t)
for k in range(int(dur // BAR) + 2):
    f = CHORDS[k % 4]
    t0 = k * BAR - 2.0
    env = np.clip((t - t0) / 3.0, 0, 1) * np.clip((t0 + BAR + 4.0 - t) / 3.0, 0, 1)
    env = np.sin(env * np.pi / 2) ** 2
    m = env > 0
    for i, fr in enumerate(f):
        for det, pan in ((-0.6, 0.7), (0.6, 0.3)):
            ph = 2 * np.pi * (fr + det) * t[m]
            v = env[m] * (np.sin(ph) + 0.18 * np.sin(2 * ph)) / (1 + i * 0.4)
            L[m] += v * pan; R[m] += v * (1 - pan)
lfo = 0.85 + 0.15 * np.sin(2 * np.pi * t / 11.0)
L *= lfo; R *= lfo
# Gentle one-pole low-pass for warmth.
a = np.exp(-2 * np.pi * 1800 / SR)
for ch in (L, R):
    y = 0.0
    for n in range(0, len(ch)):
        y = (1 - a) * ch[n] + a * y
        ch[n] = y
fade = np.clip(t / 2.0, 0, 1) * np.clip((dur - t) / 3.0, 0, 1)
L *= fade; R *= fade
peak = max(np.abs(L).max(), np.abs(R).max())
data = (np.stack([L, R], 1) / peak * 0.5 * 32767).astype("<i2")
with wave.open(out, "wb") as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes(data.tobytes())
print("wrote", out, dur)
