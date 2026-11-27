#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
if [ ! -x .deps/bin/python ]; then
  echo "Run scripts/build.sh and scripts/install-emulation-lab.sh first." >&2
  exit 1
fi
exec .deps/bin/python -I Sources/GhostEMU/image_lab.py "$@"
