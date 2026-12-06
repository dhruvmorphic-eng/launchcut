#!/bin/sh
# make.sh <projectDir> [--draft] [--4k] [--no-check]
# The one command after the shot list is approved: record -> render -> check and fix (M3) -> contact sheet.
# Needs <projectDir>/shotlist.json (and ideally site.json from scout.mjs).
set -e
here="$(cd "$(dirname "$0")" && pwd)"
dir="$1"; shift || true
[ -f "$dir/shotlist.json" ] || { echo "usage: make.sh <projectDir> [--draft]  (needs shotlist.json)" >&2; exit 2; }
"$here/setup.sh" --check
node "$here/record.mjs" "$dir"
node "$here/render.mjs" "$dir" "$@"
case " $* " in *" --no-check "*) ;; *) node "$here/check.mjs" "$dir" --fix "$@" || echo "check found errors: see $dir/out/report.md" >&2 ;; esac
"$here/sheet.sh" "$dir/out/launch.mp4" "$dir/out/sheet.png" 4 24
echo "done: $dir/out/launch.mp4  (contact sheet: $dir/out/sheet.png, check report: $dir/out/report.md, editable project: $dir/edit)"
