#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
tag=ghost-7.0.0-preview
release=GHOST-7.0.0-preview
codesign --verify --deep --strict dist/GHOST.app
plutil -lint dist/GHOST.app/Contents/Info.plist
node scripts/sbom.mjs > dist/GHOST-SBOM.cdx.json
git archive --format=tar.gz --prefix=GHOST/ "$tag" > "dist/$release-source.tar.gz"
git bundle create "dist/$release.bundle" --all
(
  cd dist
  ditto -c -k --keepParent GHOST.app "$release-macOS-arm64.zip"
  tar -czf "$release-verification.tar.gz" \
    GHOST-SBOM.cdx.json codex.toml tool-schemas.json tool-schemas-with-writes.json \
    v67/baseline v67/release-build.txt v67/release-regression.txt v67/release-http.txt \
    v67/release-guard.txt v67/release-unicorn.txt v67/schema-compatibility.json \
    v67/evidence-desktop.txt v67/proof-desktop.txt v67/packaged-proof.json \
    v67/python.txt v67/jvm.txt v67/lua-tailcall.txt v67/bridge.txt v67/ghostscript.txt \
    v67/lab.json v67/memory-proof.txt v67/knowledge-benchmark.json \
    v67/memory-proof-benchmark.json v67/native-performance.json \
    v67/release-native-performance.json
  shasum -a 256 "$release-macOS-arm64.zip" "$release-source.tar.gz" \
    "$release.bundle" "$release-verification.tar.gz" GHOST-SBOM.cdx.json > "$release-SHA256.txt"
  shasum -a 256 -c "$release-SHA256.txt"
  unzip -tq "$release-macOS-arm64.zip"
)
git bundle verify "dist/$release.bundle"
