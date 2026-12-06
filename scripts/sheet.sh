#!/bin/sh
# sheet.sh <video> <out.png> [cols] [count]  — contact sheet of evenly spaced frames, time-stamped.
v="$1"; out="$2"; cols="${3:-4}"; n="${4:-24}"
d=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$v")
tmp=$(mktemp -d)
i=0
while [ $i -lt $n ]; do
  t=$(awk "BEGIN{printf \"%.3f\", $d * ($i + 0.5) / $n}")
  ffmpeg -loglevel error -y -ss "$t" -i "$v" -frames:v 1 -vf "scale=480:-1" "$tmp/f$(printf %03d $i).png"
  i=$((i+1))
done
ffmpeg -loglevel error -y -i "$tmp/f%03d.png" -vf "tile=${cols}x$(( (n + cols - 1) / cols ))" "$out"
rm -rf "$tmp"
