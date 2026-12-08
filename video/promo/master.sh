#!/usr/bin/env bash
# Limits and normalizes the promo mix to -16 LUFS, -1 dBTP, then muxes it
# with the silent Remotion render into canary-promo.mp4.
set -euo pipefail
cd "$(dirname "$0")"
IN=work/promo-mix.wav
LIM="alimiter=limit=0.7:attack=3:release=50:level=disabled"
J=$(ffmpeg -hide_banner -i "$IN" -af "$LIM,loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json" -f null - 2>&1 | sed -n '/^{/,/^}/p')
v() { echo "$J" | python3 -c "import json,sys; print(json.load(sys.stdin)['$1'])"; }
ffmpeg -loglevel error -y -i "$IN" -af "$LIM,loudnorm=I=-16:TP=-1.5:LRA=11:measured_I=$(v input_i):measured_TP=$(v input_tp):measured_LRA=$(v input_lra):measured_thresh=$(v input_thresh):offset=$(v target_offset):linear=true,aresample=48000" work/promo-master.wav
ffmpeg -loglevel error -y -i remotion/out/promo-silent.mp4 -i work/promo-master.wav -map 0:v -map 1:a -c:v copy -c:a aac -b:a 192k -shortest -movflags +faststart canary-promo.mp4
ffmpeg -hide_banner -i canary-promo.mp4 -af ebur128=peak=true -f null - 2>&1 | grep -A12 Summary | grep -E "I:|Peak:|LRA:"
