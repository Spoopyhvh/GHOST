#!/bin/bash
set -euo pipefail
cd -P "$(dirname "$0")/.."
tag=ghost-8.1-operation-integrity
release=GHOST-8.1-operation-integrity
test "$(git rev-parse HEAD)" = "$(git rev-parse "$tag^{commit}")"
git diff --quiet HEAD --
app=dist/GHOST.app
codesign --verify --deep --strict "$app"
test "$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "8.1.0"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/src" dist/v81
python3 tests/audit_tool_coverage.py dist/v81 > dist/v81/tool-coverage.json
python3 scripts/audit-summary.py dist/v81 > dist/v81/verification.json
git archive "$tag" | tar -xf - -C "$stage/src"
git rev-parse "$tag^{commit}" > dist/v81/candidate-commit.txt
git ls-tree -r --full-tree "$tag" > dist/v81/candidate-tree.txt
python3 - "$stage/src" > dist/v81/candidate-source-sha256.txt <<'HASHES'
import hashlib
from pathlib import Path
import sys
root = Path(sys.argv[1])
for path in sorted(root.rglob("*")):
    if path.is_file():
        print(hashlib.sha256(path.read_bytes()).hexdigest(), path.relative_to(root), sep="  ")
HASHES
# Reuse the pinned package/download cache. Compilation and npm ci start fresh.
if [ -d .deps ]; then cp -cR .deps "$stage/src/.deps"; fi
(cd -P "$stage/src" && scripts/build.sh) > dist/v81/clean-rebuild.log 2>&1
python3 scripts/bundle_manifest.py "$app" > dist/v81/bundle-manifest.json
python3 scripts/bundle_manifest.py "$stage/src/dist/GHOST.app" > "$stage/rebuilt.json"
cmp dist/v81/bundle-manifest.json "$stage/rebuilt.json"
cp "$app/Contents/Resources/GHOST-SBOM.cdx.json" dist/GHOST-8.1-SBOM.cdx.json
git archive --format=tar.gz --prefix=GHOST/ "$tag" > "dist/$release-source.tar.gz"
git bundle create "dist/$release.bundle" --all
git bundle verify "dist/$release.bundle"
(
  cd dist
  ditto -c -k --keepParent GHOST.app "$release-macOS-arm64.zip"
  ditto -x -k "$release-macOS-arm64.zip" "$stage/unzip"
  codesign --verify --deep --strict "$stage/unzip/GHOST.app"
  python3 ../scripts/bundle_manifest.py "$stage/unzip/GHOST.app" > "$stage/unzip.json"
  cmp v81/bundle-manifest.json "$stage/unzip.json"
  tar -czf "$release-verification.tar.gz" v81 tool-schemas.json tool-schemas-with-writes.json codex.toml GHOST-8.1-SBOM.cdx.json
  shasum -a 256 "$release-macOS-arm64.zip" "$release-source.tar.gz" "$release.bundle" "$release-verification.tar.gz" GHOST-8.1-SBOM.cdx.json > "$release-SHA256.txt"
  shasum -a 256 -c "$release-SHA256.txt"
)
