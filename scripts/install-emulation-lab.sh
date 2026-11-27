#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
test -x .deps/bin/pip || python3 -m venv .deps
.deps/bin/pip install --disable-pip-version-check --no-deps unicorn==2.1.4
