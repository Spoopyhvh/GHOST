#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
python3 tests/engine.py
python3 tests/semantics.py
python3 tests/corpus.py
python3 tests/native_widths.py
python3 tests/native_metadata.py
node tests/native_widths_mcp.mjs
node tests/lua_source.mjs
node tests/lua-bytecode.mjs
node tests/lua_correlate.mjs
node tests/scalar-exec.mjs
node tests/offline.mjs
node tests/compat.mjs
node tests/protocol.mjs
if [ "${GHOST_SKIP_HTTP:-0}" != 1 ]; then node tests/protocol.mjs --http; fi
node tests/permissions.mjs
python3 tests/legacy.py
python3 tests/codex.py
codesign --verify --deep --strict dist/GHOST.app
plutil -lint dist/GHOST.app/Contents/Info.plist
