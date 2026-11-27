#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
cap=$(.deps/bin/python -c 'import pathlib,capstone;print(pathlib.Path(capstone.__file__).parent)')
flags="-fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer"
.deps/bin/python -m cmake -S . -B build/sanitized -DCAPSTONE_DIR="$cap" -DCMAKE_BUILD_TYPE=RelWithDebInfo "-DCMAKE_CXX_FLAGS=$flags" "-DCMAKE_OBJCXX_FLAGS=$flags"
.deps/bin/python -m cmake --build build/sanitized -j 4
cp dist/libcapstone.5.dylib build/sanitized/
GHOST_TEST_CLI="$PWD/build/sanitized/GhostCLI" python3 tests/engine.py

GHOST_TEST_CLI="$PWD/build/sanitized/GhostCLI" python3 tests/semantics.py
GHOST_TEST_CLI="$PWD/build/sanitized/GhostCLI" python3 tests/corpus.py
GHOST_TEST_CLI="$PWD/build/sanitized/GhostCLI" python3 tests/native_widths.py
GHOST_TEST_CLI="$PWD/build/sanitized/GhostCLI" python3 tests/native_metadata.py
GHOST_TEST_CLI="$PWD/build/sanitized/GhostCLI" python3 tests/architectures.py
GHOST_TEST_CLI="$PWD/build/sanitized/GhostCLI" node tests/native_stack_proof.mjs
GHOST_TEST_CLI="$PWD/build/sanitized/GhostCLI" python3 tests/ascension_native.py
