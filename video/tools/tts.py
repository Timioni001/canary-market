"""ElevenLabs text to speech with character timestamps.

Usage: python tts.py VOICE_ID OUT_BASENAME "text" [model] [speed]
Writes OUT_BASENAME.mp3 and OUT_BASENAME.json (alignment). The API key is
injected by the network proxy; this script never holds it.
"""
import base64, json, sys, urllib.request

voice, out, text = sys.argv[1], sys.argv[2], sys.argv[3]
model = sys.argv[4] if len(sys.argv) > 4 else "eleven_v4"
speed = float(sys.argv[5]) if len(sys.argv) > 5 else None
body = {"text": text, "model_id": model}
if speed:
    body["voice_settings"] = {"speed": speed}  # voice_settings.speed, 1.0 is the default
req = urllib.request.Request(
    f"https://api.elevenlabs.io/v1/text-to-speech/{voice}/with-timestamps?output_format=mp3_44100_128",
    data=json.dumps(body).encode(),
    headers={"xi-api-key": "proxy-injected", "content-type": "application/json"},
)
with urllib.request.urlopen(req, timeout=300) as r:
    d = json.load(r)
open(out + ".mp3", "wb").write(base64.b64decode(d["audio_base64"]))
json.dump({"text": text, "alignment": d.get("alignment"), "normalized": d.get("normalized_alignment")}, open(out + ".json", "w"))
print(out, "ok")
