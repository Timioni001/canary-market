"""Written-form caption text for each VO line, and a WER normalizer.

Captions show numbers and names as they are written; the TTS text spells
them out. normalize() maps both forms to the same tokens before scoring.
"""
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
