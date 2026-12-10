#!/bin/bash
set -eu
cd "$(/usr/bin/dirname "$0")/.."
scripts/core.sh
npm ci --prefer-offline --ignore-scripts --no-audit
scripts/launchers.sh
swift build --disable-sandbox -c release -debug-info-format none
stage=$(mktemp -d "$PWD/dist/.ghost-app.XXXXXXXX")
cleanup() {
  if [ ! -e dist/GHOST.app ] && [ -d "$stage/previous.app" ]; then
    mv "$stage/previous.app" dist/GHOST.app
  fi
  rm -rf "$stage"
}
trap cleanup EXIT
app="$stage/GHOST.app/Contents"
mkdir -p "$app/MacOS" "$app/Resources/dist"
cp assets/GHOST.icns "$app/Resources/"
/bin/bash scripts/bundle-node.sh "$app"
cp .build/release/GhostUI "$app/MacOS/GHOST"
cp dist/{GhostCLI,libcapstone.5.dylib} "$app/Resources/"
cp dist/{GhostCLI,libcapstone.5.dylib} "$app/Resources/dist/"
cp -R server node_modules sdk skills "$app/Resources/"
mkdir -p "$app/Resources/Sources"
cp -R Sources/GhostLua Sources/GhostExec Sources/GhostProof Sources/GhostIntelligence Sources/GhostLanguage Sources/GhostJavaScript Sources/GhostWASM Sources/GhostPython Sources/GhostJVM Sources/GhostVM "$app/Resources/Sources/"
for name in GhostMCP ghost-project GhostProof GhostEMU GhostSYM GhostVM; do
  install -m 755 scripts/bundle-launcher.sh "$app/Resources/$name"
done
for name in GhostLua GhostJavaScript GhostWASM GhostPython GhostJVM GhostJAR; do
  install -m 755 scripts/bundle-launcher.sh "$app/Resources/$name"
  install -m 755 scripts/bundle-launcher.sh "$app/Resources/dist/$name"
done
cat > "$app/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>studio.ghost.mac</string>
<key>CFBundleName</key><string>GHOST</string>
<key>CFBundleIconFile</key><string>GHOST.icns</string>
<key>CFBundleExecutable</key><string>GHOST</string>
<key>CFBundleShortVersionString</key><string>10.0.0</string>
<key>CFBundleVersion</key><string>100d1</string>
<key>CFBundleGetInfoString</key><string>Operation Titan Engineering Preview · development build</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
</dict></plist>
PLIST
cp fixtures/proof/memory-disjoint.json "$app/Resources/"
cp -R licenses "$app/Resources/"
"$app/Resources/ghost-node" scripts/sbom.mjs > "$app/Resources/GHOST-SBOM.cdx.json"
codesign --force --sign - "$stage/GHOST.app"
codesign --verify --deep --strict "$stage/GHOST.app"
if [ -d dist/GHOST.app ]; then mv dist/GHOST.app "$stage/previous.app"; fi
mv "$stage/GHOST.app" dist/GHOST.app
