"""ElevenLabs sound effects (POST /v1/sound-generation, model
eleven_text_to_sound_v3). The API key is injected by the network proxy.

    python sfx.py            # generates every effect in SFX that is missing
"""
import json, sys, urllib.request
from pathlib import Path

OUT = Path(__file__).parent / "sfx"
SFX = {
    "tick": ("Soft minimal UI tap, tiny glassy click, clean, dry, modern app interface", 0.5),
    "typing": ("Quiet fast typing on a premium laptop keyboard, soft clicky keys, close and dry", 1.2),
    "riser": ("Airy reverse whoosh riser building tension, smooth filtered noise swelling up, cinematic tech", 2.0),
    "impact": ("Deep sub bass boom impact with a bright glassy shimmer tail, modern tech product reveal", 1.6),
    "swish": ("Fast soft air swish, smooth transition whoosh, clean and short, modern motion graphics", 0.8),
    "chime": ("Bright crystal sparkle chime, short glassy shimmer, premium UI confirmation", 1.0),
    "scan": ("Soft digital scanning blips, gentle data processing ticks, futuristic interface searching", 1.2),
    "card": ("Card sliding in, smooth glass whoosh with a soft landing tap, UI motion", 0.6),
    "outro": ("Warm soft bell tone with gentle airy pad swell, elegant logo reveal, calm and premium", 2.0),
}
for name, (text, dur) in SFX.items():
    out = OUT / f"{name}.mp3"
    if out.exists() and "--force" not in sys.argv:
        continue
    body = {"text": text, "duration_seconds": dur, "prompt_influence": 0.5, "model_id": "eleven_text_to_sound_v3"}
    req = urllib.request.Request(
        "https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128",
        data=json.dumps(body).encode(),
        headers={"xi-api-key": "proxy-injected", "content-type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=120) as r:
        out.write_bytes(r.read())
    print(name, "ok", out.stat().st_size)
