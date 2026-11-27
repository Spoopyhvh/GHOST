#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
node tests/offline.mjs
node tests/evidence.mjs
node tests/javascript.mjs
node tests/wasm.mjs
node tests/lua-bytecode.mjs
node tests/python.mjs
node tests/jvm.mjs
node tests/vm-image.mjs
scripts/sanitize.sh
clang++ -std=c++23 -fsanitize=address,undefined -fobjc-arc -framework Foundation -I Sources/GhostCore tests/snapshot_json.mm -o build/sanitized/snapshot-json-test
build/sanitized/snapshot-json-test
GHOST_TEST_CLI="$PWD/build/sanitized/GhostCLI" python3 tests/audit_corpus.py
node scripts/sbom.mjs > dist/GHOST-SBOM.cdx.json
