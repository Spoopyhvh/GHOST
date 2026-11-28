#!/bin/bash
# Package GHOST 9.1 Operation Integrity II from the release tag.
set -eu
cd "$(dirname "$0")/.."
tag=ghost-9.1-operation-integrity-ii
release=GHOST-9.1-operation-integrity-ii
git rev-parse -q --verify "refs/tags/$tag" >/dev/null || { echo "Missing tag $tag" >&2; exit 2; }
codesign --verify --deep --strict dist/GHOST.app
plutil -lint dist/GHOST.app/Contents/Info.plist
test "$(plutil -extract CFBundleShortVersionString raw dist/GHOST.app/Contents/Info.plist)" = 9.1.0
dist/GHOST.app/Contents/Resources/ghost-node scripts/sbom.mjs > dist/GHOST-9.1-SBOM.cdx.json
git archive --format=tar.gz --prefix=GHOST/ "$tag" > "dist/$release-source.tar.gz"
git bundle create "dist/$release.bundle" --all
(
  cd dist
  ditto -c -k --keepParent GHOST.app "$release-macOS-arm64.zip"
  tar -czf "$release-verification.tar.gz" GHOST-9.1-SBOM.cdx.json v91
  shasum -a 256 "$release-macOS-arm64.zip" "$release-source.tar.gz" \
    "$release.bundle" "$release-verification.tar.gz" GHOST-9.1-SBOM.cdx.json > "$release-SHA256.txt"
  shasum -a 256 -c "$release-SHA256.txt"
  unzip -tq "$release-macOS-arm64.zip"
)
git bundle verify "dist/$release.bundle"
