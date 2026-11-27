#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
python3 tests/semantics.py
python3 tests/native_widths.py
node tests/proof.mjs
node tests/intelligence.mjs
node tests/javascript.mjs
node tests/wasm.mjs
node tests/lua_source.mjs
node tests/lua-bytecode.mjs
if [ "${GHOST_TEST_EMULATION_LAB:-0}" = 1 ]; then
  .deps/bin/python -I tests/emulation_lab.py
fi
