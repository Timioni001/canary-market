"""Cuts the technical walkthrough with ffmpeg: straight cuts, voiceover only,
burned-in captions in the bottom 12% of the frame, and a .srt.

Inputs: clips/*.mp4 and clips/*.json (record.mjs), vo/*.mp3 and vo/*.json
(ElevenLabs alignment). Output: canary-technical.mp4 and technical.srt.
"""
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "tools"))
from captions import cues_for, stamp, vo_words, written_units  # noqa: E402

FPS = 30
VO_AT = 0.6  # voice starts this far into each section
TAIL = 0.9  # silence after the voice before the next section
CODE_LEAD = 0.25  # code is on screen this long before the words about it

# Which phrase each navigation lines up with, in record.mjs target order.
ANCHORS = {
    "t1_root": ["This is the Canary"],
    "t2_flow": ["Here is the main flow", "The gap between them", "Signals are fully", "Each one settles", "The risk controller reads", "scores the odds", "Each limit it moves", "The perp engine loads"],
    "t3_decisions": ["Three decisions", "Second, a position", "Third, the score"],
    "t4_hardest": ["The hardest problem", "and this test proves"],
    "t6_next": ["Next comes"],
}
ORDER = ["t1_root", "t2_flow", "t3_decisions", "t4_hardest", "t5_proof", "t6_next"]


def phrase_start(vo_json, phrase):
    d = json.load(open(vo_json))
    a = d["alignment"]
    i = "".join(a["characters"]).index(phrase)
    return a["character_start_times_seconds"][i]


def marks(name):
    return json.load(open(HERE / "clips" / f"{name}.json"))["marks"]


def plan(name, vo_len):
    """Clip segments [(start, end)] for one section, in clip time."""
    end = VO_AT + vo_len + TAIL
    m = marks(name)
    if name == "t5_proof":
        get = {x["label"]: x["t"] for x in m}
        a = (get["terminal_open"] - 0.3, get["terminal_open"] + 2.4)
        b = (get["typed"] - 1.6, get["run"] + 0.8)
        used = (a[1] - a[0]) + (b[1] - b[0])
        res_at = VO_AT + phrase_start(HERE / "vo" / f"{name}.json", "One hundred forty eight") - 0.6
        if res_at > used:  # hold the running command until the result line
            b = (b[0], b[1] + res_at - used)
        used = (a[1] - a[0]) + (b[1] - b[0])
        c = (get["result"] - 0.4, get["result"] - 0.4 + end - used)
        return [a, b, c], end
    navs = [x for x in m if x["label"] == "nav_end"]
    starts = [x for x in m if x["label"] == "nav_start"]
    phrases = ANCHORS[name]
    assert len(navs) == len(phrases), (name, len(navs), len(phrases))
    vo = HERE / "vo" / f"{name}.json"
    # Section time each target's code should be on screen.
    T = [VO_AT + phrase_start(vo, p) - CODE_LEAD for p in phrases]
    lead = []
    for k, n in enumerate(navs):
        new_file = k == 0 or n["file"] != navs[k - 1]["file"]
        # The first target shows its whole Quick Open; later ones show the
        # tail of the Quick Open or the Go to Line box.
        lead.append(n["t"] - starts[k]["t"] + 0.2 if k == 0 else (2.2 if new_file else 1.3))
    # Section time each shot starts.
    S = [0.0] + [T[k] - lead[k] for k in range(1, len(navs))] + [end]
    segs = []
    for k, n in enumerate(navs):
        a = n["t"] - lead[k]
        segs.append((a, a + S[k + 1] - S[k]))
        nxt = [x for x in m if x["t"] > n["t"] and x["label"] in ("nav_start", "end")][0]["t"]
        if segs[-1][1] > nxt + 0.05:
            print(f"warning: {name} shot {k} runs past its hold by {segs[-1][1] - nxt:.2f}s", file=sys.stderr)
    return segs, end


def main():
    work = HERE / "clips" / "cut"
    work.mkdir(parents=True, exist_ok=True)
    parts, caps, t = [], [], 0.0
    for name in ORDER:
        vo_json = HERE / "vo" / f"{name}.json"
        words, vo_len = vo_words(vo_json)
        segs, end = plan(name, vo_len)
        for i, (a, b) in enumerate(segs):
            out = work / f"{name}_{i}.mp4"
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{a:.3f}", "-i", str(HERE / "clips" / f"{name}.mp4"), "-t", f"{b - a:.3f}", "-an", "-vf", f"fps={FPS},format=yuv420p", "-c:v", "libx264", "-crf", "10", "-preset", "fast", str(out)], check=True)
            parts.append(out)
        for c in cues_for(written_units(words)):
            caps.append({"start": t + VO_AT + c["start"], "end": t + VO_AT + c["end"], "lines": c["lines"]})
        caps_vo = (t + VO_AT, vo_json)
        parts_vo.append(caps_vo)
        print(f"{name:<13} {t:7.2f}s +{end:6.2f}s  shots {len(segs)}")
        t += end
    for a, b in zip(caps, caps[1:]):
        if 0 < b["start"] - a["end"] < 0.6:
            a["end"] = b["start"]
    srt = "\n".join(f"{i}\n{stamp(c['start'])} --> {stamp(c['end'])}\n" + "\n".join(c["lines"]) + "\n" for i, c in enumerate(caps, 1))
    (HERE / "technical.srt").write_text(srt)

    # Video: concatenate the straight cuts.
    (work / "list.txt").write_text("".join(f"file '{p}'\n" for p in parts))
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(work / "list.txt"), "-c", "copy", str(work / "video.mp4")], check=True)
    # Voice: each section's VO at its offset, then loudness to -16 LUFS.
    inputs, filt = [], []
    for i, (at, vo_json) in enumerate(parts_vo):
        inputs += ["-i", str(vo_json).replace(".json", ".mp3")]
        filt.append(f"[{i}]adelay={int(at * 1000)}:all=1[a{i}]")
    filt.append("".join(f"[a{i}]" for i in range(len(parts_vo))) + f"amix=inputs={len(parts_vo)}:normalize=0,apad=whole_dur={t:.3f},atrim=0:{t:.3f}[vo]")
    subprocess.run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", ";".join(filt), "-map", "[vo]", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", str(work / "vo.wav")], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(work / "vo.wav"), "-af", "alimiter=limit=0.6:attack=5:release=60:level=disabled", "-c:a", "pcm_s16le", str(work / "vol.wav")], check=True)
    r = subprocess.run(["ffmpeg", "-hide_banner", "-i", str(work / "vol.wav"), "-af", "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-"], capture_output=True, text=True)
    ln = json.loads(r.stderr[r.stderr.rfind("{"):])
    af = f"loudnorm=I=-16:TP=-1.5:LRA=11:measured_I={ln['input_i']}:measured_TP={ln['input_tp']}:measured_LRA={ln['input_lra']}:measured_thresh={ln['input_thresh']}:offset={ln['target_offset']}:linear=true"
    # Captions: bottom 12% of 1080 is y >= 950. 34 px text on a dark box, two
    # lines at most, bottom margin 18 px.
    style = "PlayResX=1920,PlayResY=1080,FontName=DejaVu Sans,FontSize=34,PrimaryColour=&H00FFFFFF,BackColour=&H40000000,BorderStyle=3,Outline=8,Shadow=0,Alignment=2,MarginV=18"
    srt_path = str(HERE / "technical.srt").replace(":", r"\:")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(work / "video.mp4"), "-i", str(work / "vol.wav"),
                    "-vf", f"subtitles='{srt_path}':original_size=1920x1080:force_style='{style}'",
                    "-af", af, "-c:v", "libx264", "-profile:v", "high", "-preset", "slow", "-crf", "16", "-pix_fmt", "yuv420p", "-r", str(FPS),
                    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", "-shortest", str(HERE / "canary-technical.mp4")], check=True)
    print(f"total {t:.2f}s ({int(t // 60)}:{t % 60:05.2f}), {len(caps)} captions")


parts_vo = []

if __name__ == "__main__":
    main()
