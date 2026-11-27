#!/bin/bash
set -eu
cd -P "$(dirname "$0")/.."
tag=ghost-8.0-engineering-preview
release=GHOST-8.0-engineering-preview
app=dist/GHOST.app
codesign --verify --deep --strict "$app"
plutil -lint "$app/Contents/Info.plist"
cp "$app/Contents/Resources/GHOST-SBOM.cdx.json" dist/GHOST-8.0-SBOM.cdx.json
git archive --format=tar.gz --prefix=GHOST/ "$tag" > "dist/$release-source.tar.gz"
git bundle create "dist/$release.bundle" --all
(
  cd dist
  ditto -c -k --keepParent GHOST.app "$release-macOS-arm64.zip"
  tar -czf "$release-verification.tar.gz" \
    GHOST-8.0-SBOM.cdx.json codex.toml tool-schemas.json tool-schemas-with-writes.json \
    v8/baseline v8/release-build.txt v8/release-regression.txt v8/release-http.txt v8/release-guard.txt \
    v8/portable-package-clean-env.txt v8/portable-package-clean-env-headless.txt \
    v8/portable-package-pin-negative.txt v8/portable-package-target-red.txt \
    v8/guest-image.json v8/guest-image-tests.txt v8/guest-legacy.txt \
    v8/heldout.json v8/lab.json v8/native-stack.txt v8/mcp-budget.txt v8/write-gate.txt \
    v8/lua-reconstruction.json v8/lua-bytecode.txt v8/lua-bytecode-benchmark.json v8/lua-mcp.txt \
    v8/lldb-sandbox.json v8/lldb-authorized.json v8/schema-parity.json v8/upgrade.txt v8/desktop.txt
  shasum -a 256 "$release-macOS-arm64.zip" "$release-source.tar.gz" \
    "$release.bundle" "$release-verification.tar.gz" GHOST-8.0-SBOM.cdx.json > "$release-SHA256.txt"
  shasum -a 256 -c "$release-SHA256.txt"
  unzip -tq "$release-macOS-arm64.zip"
)
git bundle verify "dist/$release.bundle"
