#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d "${TMPDIR:-/tmp}/ghost-titan-desktop.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
swiftc -O -target arm64-apple-macos14.0 Sources/GhostUI/ComparisonInspector.swift \
  tests/titan_comparison_inspector.swift -o "$work/comparison"
"$work/comparison" verification/titan/zlib-paired.json
dist/GhostCLI dist/GHOST.app/Contents/MacOS/GHOST auto 0 16384 > "$work/application.json"
swiftc -O Sources/GhostUI/FunctionAddressIndex.swift tests/titan_function_navigation.swift -o "$work/navigation"
"$work/navigation" "$work/application.json"
