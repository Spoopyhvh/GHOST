#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
python3 tests/engine.py
python3 tests/semantics.py
python3 tests/corpus.py
node tests/compat.mjs
node tests/protocol.mjs
node tests/protocol.mjs --http
node tests/permissions.mjs
python3 tests/legacy.py
python3 tests/codex.py
codesign --verify --deep --strict dist/GHOST.app
plutil -lint dist/GHOST.app/Contents/Info.plist
