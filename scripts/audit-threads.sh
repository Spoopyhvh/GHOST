#!/bin/bash
set -eu
cd -P "$(dirname "$0")/.."
cap=$(.deps/bin/python -c 'import pathlib,capstone;print(pathlib.Path(capstone.__file__).parent)')
flags="-fsanitize=thread -fno-omit-frame-pointer"
.deps/bin/python -m cmake -S . -B build/tsan -DCAPSTONE_DIR="$cap" -DCMAKE_BUILD_TYPE=RelWithDebInfo "-DCMAKE_CXX_FLAGS=$flags" "-DCMAKE_OBJCXX_FLAGS=$flags"
.deps/bin/python -m cmake --build build/tsan -j 4
cp dist/libcapstone.5.dylib build/tsan/
clang++ -std=c++23 -fsanitize=thread -I Sources/GhostCore/include tests/audit_threads.cpp build/tsan/libGhostCore.a "$cap/lib/libcapstone.dylib" -framework Foundation -Wl,-rpath,@executable_path -o build/tsan/audit-threads
build/tsan/audit-threads
