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
node tests/lua-reconstruction.mjs
node tests/lua_correlate.mjs
node tests/scalar-exec.mjs
node tests/offline.mjs
node tests/store_cache.mjs
node tests/proof.mjs
node tests/native_stack_proof.mjs
node tests/intelligence.mjs
node tests/evidence.mjs
node tests/javascript.mjs
node tests/wasm.mjs
if [ "${GHOST_TEST_EMULATION_LAB:-0}" = 1 ]; then
  .deps/bin/python -I tests/emulation_lab.py
  .deps/bin/python -I tests/emulation_image.py
  .deps/bin/python -I tests/audit_guest.py
fi
python3 tests/architectures.py
node tests/vm-image.mjs
node tests/memory-proof.mjs
node tests/python.mjs
node tests/jvm.mjs
node tests/knowledge.mjs
node tests/program.mjs
node tests/program-cli.mjs
node tests/bridge.mjs
node tests/static-language-integration.mjs dist/GHOST.app/Contents/Resources
node tests/compat.mjs
node tests/protocol.mjs
if [ "${GHOST_SKIP_HTTP:-0}" != 1 ]; then
  node tests/protocol.mjs --http
  node tests/permissions.mjs --http
fi
node tests/permissions.mjs
node tests/mcp_budget.mjs
node tests/write_gate.mjs
python3 tests/audit_input.py
python3 tests/audit_native_elf.py
python3 tests/audit_native_flags.py
python3 tests/audit_native_flow.py
python3 tests/audit_native_cfg.py
node tests/audit_proof.mjs
node tests/audit_proof_runtime.mjs
node tests/audit_proof_mcp.mjs
node tests/audit_address.mjs
node tests/audit_lua.mjs
node tests/audit_language_scope.mjs
node tests/audit_store.mjs
node tests/audit_mcp.mjs
python3 tests/legacy.py
python3 tests/codex.py
dist/GHOST.app/Contents/Resources/ghost-node tests/packaged-runtime.mjs
codesign --verify --deep --strict dist/GHOST.app
plutil -lint dist/GHOST.app/Contents/Info.plist
