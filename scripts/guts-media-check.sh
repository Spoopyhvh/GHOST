#!/bin/bash
# Generate original disposable media. ffmpeg is a test dependency only.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
ffmpeg -v error -f lavfi -i testsrc2=size=320x180:rate=12 -t 1 -c:v libx264 -pix_fmt yuv420p "$work/loop.mp4"
ffmpeg -v error -i "$work/loop.mp4" -c copy "$work/loop.mov"
ffmpeg -v error -i "$work/loop.mp4" -frames:v 1 "$work/still.png"
ffmpeg -v error -i "$work/loop.mp4" -vf scale=120:68 "$work/motion.gif"
swiftc -O Sources/GhostUI/{AppearanceSettings,ThemeMedia,GutsTheme}.swift tests/guts_media.swift -o "$work/check"
"$work/check" "$work" | tee "$work/result"
grep -qx "GUTS media checks passed" "$work/result"
