"""Word error rate of a finished video against its .srt.

Transcribes the video's mixed audio with faster-whisper (small.en) and
scores it against the caption text, after both pass through normalize()
so "108" and "one hundred and eight" count as the same words.

    python wer.py video.mp4 captions.srt
"""
import re
import subprocess
import sys

import jiwer
import numpy as np
from faster_whisper import WhisperModel

from captions import normalize


def srt_text(path):
    out = []
    for block in open(path).read().strip().split("\n\n"):
        lines = block.splitlines()[2:]
        out.append(" ".join(lines))
    return " ".join(out)


def main(video, srt):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", video, "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], capture_output=True, check=True).stdout
    audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768
    model = WhisperModel("small.en", device="cpu", compute_type="int8")
    segs, _ = model.transcribe(audio, beam_size=5)
    hyp = " ".join(s.text for s in segs)
    ref = " ".join(normalize(srt_text(srt)))
    hyp_n = " ".join(normalize(hyp))
    o = jiwer.process_words(ref, hyp_n)
    errs = o.substitutions + o.deletions + o.insertions
    n = len(ref.split())
    print(f"words {n}  substitutions {o.substitutions}  deletions {o.deletions}  insertions {o.insertions}")
    print(f"WER {errs / n * 100:.2f}%")
    for chunk in o.alignments[0]:
        if chunk.type != "equal":
            r = " ".join(ref.split()[chunk.ref_start_idx:chunk.ref_end_idx])
            h = " ".join(hyp_n.split()[chunk.hyp_start_idx:chunk.hyp_end_idx])
            print(f"  {chunk.type}: ref [{r}] hyp [{h}]")


if __name__ == "__main__":
    main(*sys.argv[1:3])
