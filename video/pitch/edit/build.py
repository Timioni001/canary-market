"""Builds the pitch edit decision list for Remotion, plus the .srt.

Inputs: clips/*.json (click and hover logs from record.mjs), vo/*.json
(ElevenLabs alignment). Output: remotion/public/edl.json and pitch.srt.

Every time in SCENES is in seconds. Segment times are clip times; zoom,
callout and card times are scene times (scene start = 0).
"""
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PITCH = HERE.parent
sys.path.insert(0, str(PITCH.parent / "tools"))
from captions import WRITTEN  # noqa: E402

FPS = 30
W, H = 1920, 1080
ZOOM_MAX = 1.8


def clip_events(name):
    return json.loads((PITCH / "clips" / f"{name}.json").read_text())["events"]


def box_near(name, t, kinds=("hover", "click")):
    """Centre of the hover or click box logged closest to clip time t."""
    ev = [e for e in clip_events(name) if e["type"] in kinds and "box" in e]
    e = min(ev, key=lambda e: abs(e["t"] - t))
    b = e["box"]
    return b["x"] + b["w"] / 2, b["y"] + b["h"] / 2


# Zoom keyframe helpers. Z(t, s, cx, cy): at scene time t, ease over 350 ms
# to scale s centred on (cx, cy) in video px. ZB uses a logged box centre.
def Z(t, s, cx=W / 2, cy=H / 2):
    return {"t": t, "s": min(s, ZOOM_MAX), "cx": cx, "cy": cy}


def ZB(t, s, clip, clip_t, dx=0, dy=0):
    cx, cy = box_near(clip, clip_t)
    return Z(t, s, cx + dx, cy + dy)


S1, S2, S3, S4, S5, S6, S7, S8 = "s1_intro", "s2_hook", "s3_trade", "s4_instinct", "s5_reflexes", "s6_why", "s7_team", "s8_vision"

SCENES = [
    {
        "id": S1, "vo": 0.5,
        "segments": [[S1, 0.9, 12.0]],
        "zooms": [Z(0, 1.0), Z(5.4, 1.55, 1270, 380)],
        "callouts": [{"t": 6.6, "dur": 3.4, "text": "Live devnet data"}],
        "cards": [{"kind": "title", "t": 0, "dur": 1.3}],
    },
    {
        "id": S2, "vo": 0.3,
        "segments": [[S2, 3.0, 26.5]],
        "zooms": [Z(0, 1.0), Z(2.4, 1.4, 960, 380), Z(9.2, 1.6, 960, 450), ZB(19.9, 1.8, S2, 23.4, dx=180)],
        "callouts": [{"t": 13.0, "dur": 3.0, "text": "108 healthy accounts liquidated"}, {"t": 16.2, "dur": 3.4, "text": "Vault loses $113,543"}],
    },
    {
        "id": S3, "vo": 0.4,
        "segments": [[S3, 3.4, 7.0], [S3, 8.9, 9.9], [S3, 12.0, 13.6], [S3, 13.8, 21.6]],
        "zooms": [Z(0, 1.45, 1420, 300), Z(1.3, 1.55, 960, 400), Z(4.8, 1.5, 1450, 760), Z(6.3, 1.6, 958, 420), Z(10.9, 1.45, 1380, 720)],
        "callouts": [{"t": 5.0, "dur": 1.6, "text": "Free test funds"}, {"t": 11.0, "dur": 2.8, "text": "Real devnet transaction"}],
    },
    {
        "id": S4, "vo": 0.3,
        "segments": [[S4, 2.5, 27.9]],
        "zooms": [Z(0, 1.0), Z(1.2, 1.45, 700, 330), Z(7.8, 1.25, 960, 540), Z(10.6, 1.6, 990, 560), ZB(18.3, 1.7, S4, 23.2, dx=180, dy=60)],
        "callouts": [{"t": 12.4, "dur": 4.0, "text": "Will SOL drift 5% this hour?"}, {"t": 21.6, "dur": 3.4, "text": "Signals fold into one score"}],
    },
    {
        "id": S5, "vo": 0.3,
        "segments": [[S5, 2.2, 11.9], [S5, 12.6, 19.5]],
        "zooms": [Z(0, 1.0), Z(1.2, 1.4, 960, 380), ZB(4.8, 1.8, S5, 7.3), Z(8.7, 1.0), Z(11.7, 1.55, 976, 420)],
        "callouts": [{"t": 5.0, "dur": 3.2, "text": "Reflexes tighten max leverage"}, {"t": 12.4, "dur": 3.6, "text": "Every Reflex, public on chain"}],
    },
    {
        "id": S6, "vo": 0.3,
        "segments": [[S6, 2.3, 15.0], [S6, 18.5, 30.5], [S6, 37.0, 41.5]],
        "zooms": [Z(0, 1.2, 760, 480), ZB(1.6, 1.7, S6, 4.1, dx=160), ZB(6.5, 1.7, S6, 9.0, dx=-80), Z(12.7, 1.0), Z(13.4, 1.4, 960, 400), Z(15.6, 1.5, 960, 470), Z(24.7, 1.0), ZB(25.1, 1.6, S6, 38.7, dx=420)],
        "callouts": [{"t": 2.2, "dur": 3.4, "text": "Settles on a reference price"}, {"t": 16.8, "dur": 3.0, "text": "0 false liquidations"}, {"t": 25.6, "dur": 3.2, "text": "Verified by ZK proof"}],
    },
    {
        "id": S7, "vo": 0.3,
        "segments": [[S7, 1.6, 12.9]],
        "zooms": [Z(0, 1.0), Z(3.4, 1.5, 900, 600)],
        "callouts": [{"t": 6.0, "dur": 3.6, "text": "7 programs live on devnet"}],
        "cards": [{"kind": "name", "t": 0, "dur": 1.5}],
    },
    {
        "id": S8, "vo": 0.3,
        "segments": [[S8, 2.2, 21.0]],
        "zooms": [Z(0, 1.0), ZB(1.5, 1.5, S8, 4.0, dx=120), Z(5.6, 1.6, 960, 330), Z(10.3, 1.0), Z(12.6, 1.4, 960, 330)],
        "callouts": [{"t": 6.0, "dur": 3.4, "text": "Any Solana program can read"}],
        "tail": {"kind": "end", "dur": 3.6},
    },
]


def vo_words(name):
    """Spoken words with start and end times from the TTS alignment."""
    a = json.loads((PITCH / "vo" / f"{name}.json").read_text())["alignment"]
    ch, st, en = a["characters"], a["character_start_times_seconds"], a["character_end_times_seconds"]
    words, cur, s0 = [], "", None
    for c, s, e in zip(ch, st, en):
        if c == " ":
            if cur:
                words.append([cur, s0, last])
            cur, s0 = "", None
            continue
        if s0 is None:
            s0 = s
        cur += c
        last = e
    if cur:
        words.append([cur, s0, last])
    return words, en[-1]


def bare(w):
    return re.sub(r"[^a-z0-9-]", "", w.lower())


def written_units(words):
    """Merge spoken phrases that have a written form into one unit."""
    out, i = [], 0
    phrases = [(a.lower().split(), b) for a, b in WRITTEN]
    while i < len(words):
        for sp, wr in phrases:
            n = len(sp)
            if [bare(w[0]) for w in words[i:i + n]] == sp:
                tail = re.sub(r"^.*?([^\w%$-]*)$", r"\1", words[i + n - 1][0])
                out.append([wr + tail, words[i][1], words[i + n - 1][2]])
                i += n
                break
        else:
            out.append(list(words[i]))
            i += 1
    return out


def wrap(text, width=42):
    lines, cur = [], ""
    for w in text.split():
        if cur and len(cur) + 1 + len(w) > width:
            lines.append(cur)
            cur = w
        else:
            cur = f"{cur} {w}".strip()
    lines.append(cur)
    return lines


def cues_for(units):
    cues, cur = [], []
    for u in units:
        trial = " ".join(x[0] for x in cur + [u])
        if cur and len(wrap(trial)) > 2:
            cues.append(cur)
            cur = []
        cur.append(u)
        text = " ".join(x[0] for x in cur)
        if re.search(r"[.?!]$", u[0]) and len(text) >= 10:
            cues.append(cur)
            cur = []
        elif u[0].endswith(",") and len(text) >= 30:
            cues.append(cur)
            cur = []
    if cur:
        cues.append(cur)
    return [{"text": " ".join(x[0] for x in c), "lines": wrap(" ".join(x[0] for x in c)), "start": c[0][1], "end": c[-1][2]} for c in cues]


def build():
    t = 0.0
    scenes, captions, cursor_all = [], [], []
    for sc in SCENES:
        words, vo_len = vo_words(sc["id"])
        footage = sum(b - a for _, a, b in sc["segments"])
        dur = footage
        vo_at = sc["vo"]
        # Map clip events into scene time through the segments.
        evs = clip_events(sc["segments"][0][0])
        pos, clicks, cursor = 0.0, [], []
        prev = None
        for clip, a, b in sc["segments"]:
            for e in clip_events(clip):
                if e["type"] not in ("hover", "click") or "box" not in e:
                    continue
                c = (e["box"]["x"] + e["box"]["w"] / 2, e["box"]["y"] + e["box"]["h"] / 2)
                if a <= e["t"] <= b:
                    st = pos + e["t"] - a
                    cursor.append({"t0": max(pos, st - 0.55), "t1": st, "x": c[0], "y": c[1]})
                    if e["type"] == "click":
                        clicks.append({"t": st, "x": c[0], "y": c[1]})
            pos += b - a
        seg_out, p = [], 0.0
        for clip, a, b in sc["segments"]:
            seg_out.append({"src": f"clips/{clip}.mp4", "from": round(p * FPS), "trim": round(a * FPS), "frames": round((b - a) * FPS)})
            p += b - a
        frames = sum(s["frames"] for s in seg_out)
        cues = cues_for(written_units(words))
        for c in cues:
            captions.append({"start": t + vo_at + c["start"], "end": t + vo_at + c["end"], "lines": c["lines"], "text": c["text"]})
        if vo_at + vo_len > dur - 0.2:
            print(f"warning: {sc['id']} VO ends at {vo_at + vo_len:.2f}s, footage {dur:.2f}s", file=sys.stderr)
        scenes.append({
            "id": sc["id"], "start": round(t * FPS), "frames": frames,
            "vo": {"src": f"vo/{sc['id']}.mp3", "at": round(vo_at * FPS)},
            "segments": seg_out, "zooms": sc["zooms"], "callouts": sc.get("callouts", []),
            "cards": sc.get("cards", []), "clicks": clicks, "cursor": cursor,
        })
        t += frames / FPS
        if "tail" in sc:
            scenes.append({"id": "end", "start": round(t * FPS), "frames": round(sc["tail"]["dur"] * FPS), "tail": sc["tail"]["kind"]})
            t += sc["tail"]["dur"]
    # Hold each caption until the next one when the gap is short.
    for a, b in zip(captions, captions[1:]):
        if 0 < b["start"] - a["end"] < 0.6:
            a["end"] = b["start"]
    total = round(t * FPS)
    edl = {"fps": FPS, "width": W, "height": H, "frames": total, "scenes": scenes, "captions": captions}
    out = PITCH / "remotion" / "public" / "edl.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(edl, indent=1))
    srt = []
    for i, c in enumerate(captions, 1):
        srt.append(f"{i}\n{stamp(c['start'])} --> {stamp(c['end'])}\n" + "\n".join(c["lines"]) + "\n")
    (PITCH / "pitch.srt").write_text("\n".join(srt))
    print(f"total {t:.2f}s ({int(t // 60)}:{t % 60:05.2f}), {len(captions)} captions")
    for s in scenes:
        print(f"  {s['id']:<12} {s['start'] / FPS:7.2f}s +{s['frames'] / FPS:6.2f}s")


def stamp(x):
    ms = round(x * 1000)
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{h:02}:{m:02}:{s:02},{ms:03}"


if __name__ == "__main__":
    build()
