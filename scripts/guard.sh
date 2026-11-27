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
node scripts/sbom.mjs > dist/GHOST-SBOM.cdx.json
