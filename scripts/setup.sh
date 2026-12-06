#!/bin/sh
# setup.sh [--check]
# Installs launchcut's pinned dependencies into this repo's node_modules. Nothing system-wide.
#   --check   only verify, install nothing
set -e
root="$(cd "$(dirname "$0")/.." && pwd)"
fail=0
need() { command -v "$1" >/dev/null 2>&1 || { echo "missing: $1 ($2)" >&2; fail=1; }; }
need node "Node.js 22.19 or newer"
need ffmpeg "FFmpeg, https://ffmpeg.org/download.html"
need ffprobe "comes with FFmpeg"
if command -v node >/dev/null 2>&1; then
  node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=19)?0:1)' \
    || { echo "Node $(node -v) is too old: HyperFrames needs 22.19+" >&2; fail=1; }
fi
# Recording uses your installed Google Chrome (no browser download). Override with LAUNCHCUT_CHANNEL=chromium.
if [ "${LAUNCHCUT_CHANNEL:-chrome}" = "chrome" ]; then
  [ -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ] || command -v google-chrome >/dev/null 2>&1 \
    || { echo "Google Chrome not found. Install it, or set LAUNCHCUT_CHANNEL=chromium and run: npx playwright install chromium" >&2; fail=1; }
fi
[ $fail -eq 0 ] || exit 1

if [ "$1" = "--check" ]; then
  [ -x "$root/node_modules/.bin/hyperframes" ] && [ -d "$root/node_modules/playwright" ] \
    || { echo "dependencies not installed: run scripts/setup.sh" >&2; exit 1; }
  exit 0
fi

# Pinned versions come from package.json / package-lock.json.
export HYPERFRAMES_NO_TELEMETRY=1 DO_NOT_TRACK=1 HYPERFRAMES_NO_UPDATE_CHECK=1 HYPERFRAMES_SKIP_SKILLS=1 HYPERFRAMES_NO_OPTIONAL_INSTALL=1
cd "$root" && npm ci --no-fund --no-audit
echo "launchcut ready (HyperFrames $(node -p 'require("./node_modules/hyperframes/package.json").version'), Playwright $(node -p 'require("./node_modules/playwright/package.json").version'))"
