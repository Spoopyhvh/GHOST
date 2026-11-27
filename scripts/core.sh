#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
test -x .deps/bin/python || python3 -m venv .deps
.deps/bin/python -m pip install --disable-pip-version-check capstone==5.0.6 cmake==3.31.6
cap=$(.deps/bin/python -c 'import pathlib,capstone;print(pathlib.Path(capstone.__file__).parent)')
.deps/bin/python -m cmake -S . -B build -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_DEPLOYMENT_TARGET=14.0 -DCAPSTONE_DIR="$cap"
.deps/bin/python -m cmake --build build -j 4
mkdir -p dist
cp "$cap/lib/libcapstone.dylib" dist/libcapstone.5.dylib
cp build/GhostCLI dist/
clang -arch arm64 -O1 fixtures/branches.c -o fixtures/branches-arm64
clang -arch x86_64 -O1 fixtures/branches.c -o fixtures/branches-x64
lipo -create fixtures/branches-arm64 fixtures/branches-x64 -output fixtures/branches-fat
clang -arch arm64 -c fixtures/joins.S -o fixtures/joins-arm64.o
clang -arch x86_64 -c fixtures/joins.S -o fixtures/joins-x64.o
