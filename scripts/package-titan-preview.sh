#!/bin/bash
# Build a self-contained archive and a recoverable source history for this checkpoint.
set -euo pipefail
cd "$(dirname "$0")/.."
test -z "$(git status --porcelain)" || { echo "Commit the checkpoint before packaging" >&2; exit 1; }
revision=$(git rev-parse --short=12 HEAD)
archives="dist/titan-packages/$revision"
mkdir -p "$archives"
scripts/build.sh
app=dist/GHOST.app
code="$app/Contents/Resources"
"$code/ghost-node" tests/packaged-runtime.mjs
GHOST_TEST_RESOURCES="$PWD/$code" "$code/ghost-node" tests/titan_navigation.mjs
codesign --verify --deep --strict "$app"
plutil -lint "$app/Contents/Info.plist"
test "$(plutil -extract CFBundleVersion raw "$app/Contents/Info.plist")" = 100d1
git archive --format=tar.gz --prefix=GHOST-Titan/ --output="$archives/source.tar.gz" HEAD
git bundle create "$archives/history.bundle" HEAD --tags
git bundle verify "$archives/history.bundle"
cp "$code/GHOST-SBOM.cdx.json" "$archives/SBOM.cdx.json"
git rev-parse HEAD > "$archives/REVISION"
ditto -c -k --keepParent "$app" "$archives/GHOST-Titan-Engineering-Preview.zip"
(
  cd "$archives"
  unzip -tq GHOST-Titan-Engineering-Preview.zip
  shasum -a 256 GHOST-Titan-Engineering-Preview.zip source.tar.gz history.bundle SBOM.cdx.json REVISION > SHA256.txt
  shasum -a 256 -c SHA256.txt
)
