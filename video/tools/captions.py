"""Written-form caption text for each VO line, and a WER normalizer.

Captions show numbers and names as they are written; the TTS text spells
them out. normalize() maps both forms to the same tokens before scoring.
"""
import json
import re

WRITTEN = [
    ("one hundred and thirteen thousand dollars", "$113,000"),
    ("seventy seven thousand dollars", "$77,000"),
    ("one hundred and eight", "108"),
    ("one hundred forty eight", "148"),
    ("five hundred dollar", "$500"),
    ("seven percent", "7%"),
    ("five percent", "5%"),
    ("Teemee-oh-nee", "Timioni001"),
    ("dev net", "devnet"),
    ("zero knowledge", "zero-knowledge"),
    ("loan to value", "loan-to-value"),
    ("twenty x", "20x"),
]

def written(text: str) -> str:
    for a, b in WRITTEN:
        text = text.replace(a, b)
    return text

NUM = {"0": "zero", "5": "five", "7": "seven", "20": "twenty", "108": "one hundred eight", "113000": "one hundred thirteen thousand", "77000": "seventy seven thousand", "500": "five hundred", "148": "one hundred forty eight"}

def normalize(text: str) -> list[str]:
    t = text.lower().replace("timioni001", "timioni").replace("dev net", "devnet").replace("pm-amm", "pmamm")
    t = re.sub(r"(\d)\s*,\s*(\d{3})", r"\1\2", t)
    t = re.sub(r"\$(\d[\d,]*)", lambda m: m.group(1).replace(",", "") + " dollars", t)
    t = re.sub(r"(\d+)\s*%", r"\1 percent", t)
    t = re.sub(r"(\d+)x\b", r"\1 x", t)
    t = re.sub(r"\d+", lambda m: NUM.get(m.group(0), m.group(0)), t)
    t = t.replace(" and ", " ").replace("-", " ")
    t = re.sub(r"\band\b", " ", t) if False else t
    return re.sub(r"[^a-z0-9 ]", " ", t).split()


# Caption cues from ElevenLabs character alignment, shared by both videos.

def vo_words(path):
    """Spoken words with start and end times from the TTS alignment."""
    a = json.load(open(path))["alignment"]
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

def stamp(x):
    ms = round(x * 1000)
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{h:02}:{m:02}:{s:02},{ms:03}"
