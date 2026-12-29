#!/bin/sh
# raw.wav → −14 LUFS, −1 dBTP (loudnorm 2패스) → public/mix.wav
cd "$(dirname "$0")" && python3 build.py && T="I=-14:TP=-1.2:LRA=11"
m=$(ffmpeg -hide_banner -i raw.wav -af "loudnorm=$T:print_format=json" -f null - 2>&1 | sed -n '/^{/,/^}/p')
v() { echo "$m" | sed -n "s/.*\"$1\" : \"\(.*\)\".*/\1/p"; }
ffmpeg -y -v error -i raw.wav -af "loudnorm=$T:measured_I=$(v input_i):measured_TP=$(v input_tp):measured_LRA=$(v input_lra):measured_thresh=$(v input_thresh):offset=$(v target_offset):linear=true" -ar 48000 -c:a pcm_s16le ../public/mix.wav
ffmpeg -hide_banner -i ../public/mix.wav -af ebur128=peak=true -f null - 2>&1 | grep -E "^ +(I|LRA|Peak):"
