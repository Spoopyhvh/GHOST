#!/bin/bash
set -euo pipefail
cd -P "$(dirname "$0")/.."
case "${1:-integrity}" in
  integrity)
    tag=ghost-8.1-operation-integrity
    release=GHOST-8.1-operation-integrity
    evidence=v81
    revision=8.1.0
    ;;
  ascension)
    tag=ghost-9.0-operation-ascension
    release=GHOST-9.0-operation-ascension
    evidence=v90
    revision=9.0.0
    ;;
  *)
    echo "Usage: $0 [integrity|ascension]" >&2
    exit 2
    ;;
esac
sbom="GHOST-${revision%.0}-SBOM.cdx.json"
test "$(git rev-parse HEAD)" = "$(git rev-parse "$tag^{commit}")"
git diff --quiet HEAD --
app=dist/GHOST.app
codesign --verify --deep --strict "$app"
test "$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "$revision"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/src" "dist/$evidence"
if [ "$evidence" = v81 ]; then
  python3 tests/audit_tool_coverage.py dist/v81 > dist/v81/tool-coverage.json
  python3 scripts/audit-summary.py dist/v81 > dist/v81/verification.json
else
  python3 scripts/ascension-summary.py dist/v90 > dist/v90/verification.json
  node -e 'const p=require("node:path"); console.log("[mcp_servers.ghost]\ncommand = " +
    JSON.stringify(p.resolve("dist/GHOST.app/Contents/Resources/GhostMCP")) +
    "\nstartup_timeout_sec = 15\ntool_timeout_sec = 30")' > dist/v90/codex-packaged.toml
fi
git archive "$tag" | tar -xf - -C "$stage/src"
git rev-parse "$tag^{commit}" > "dist/$evidence/candidate-commit.txt"
git ls-tree -r --full-tree "$tag" > "dist/$evidence/candidate-tree.txt"
python3 - "$stage/src" > "dist/$evidence/candidate-source-sha256.txt" <<'HASHES'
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
(cd -P "$stage/src" && scripts/build.sh) > "dist/$evidence/clean-rebuild.log" 2>&1
python3 scripts/bundle_manifest.py "$app" > "dist/$evidence/bundle-manifest.json"
python3 scripts/bundle_manifest.py "$stage/src/dist/GHOST.app" > "$stage/rebuilt.json"
cmp "dist/$evidence/bundle-manifest.json" "$stage/rebuilt.json"
cp "$app/Contents/Resources/GHOST-SBOM.cdx.json" "dist/$sbom"
git archive --format=tar.gz --prefix=GHOST/ "$tag" > "dist/$release-source.tar.gz"
git bundle create "dist/$release.bundle" --all
git bundle verify "dist/$release.bundle"
(
  cd dist
  ditto -c -k --keepParent GHOST.app "$release-macOS-arm64.zip"
  ditto -x -k "$release-macOS-arm64.zip" "$stage/unzip"
  codesign --verify --deep --strict "$stage/unzip/GHOST.app"
  python3 ../scripts/bundle_manifest.py "$stage/unzip/GHOST.app" > "$stage/unzip.json"
  cmp "$evidence/bundle-manifest.json" "$stage/unzip.json"
  printf 'Verified identical signed bundle manifest after rebuild and extraction\n'
  tar -czf "$release-verification.tar.gz" "$evidence" tool-schemas.json tool-schemas-with-writes.json codex.toml "$sbom"
  shasum -a 256 "$release-macOS-arm64.zip" "$release-source.tar.gz" "$release.bundle" "$release-verification.tar.gz" "$sbom" > "$release-SHA256.txt"
  shasum -a 256 -c "$release-SHA256.txt"
)
