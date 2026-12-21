#!/bin/bash
# Tests that need Node.js but no native build. They run on macOS and Linux.
set -eu
cd "$(dirname "$0")/.."
for name in lua_source lua-bytecode lua-virtual lua-reconstruction lua_correlate \
  javascript python jvm jvm-pseudocode jvm-objects jar proof memory-proof \
  audit_proof_runtime write_gate fuzz_readers; do
  echo "== $name"
  node "tests/$name.mjs"
done
