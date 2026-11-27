#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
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
cat > "$app/Resources/ghost-node" <<SCRIPT
#!/bin/sh
for candidate in "\${GHOST_NODE:-}" "$(command -v node)" /opt/homebrew/bin/node /usr/local/bin/node; do
  if [ -n "\$candidate" ] && [ -x "\$candidate" ]; then
    exec "\$candidate" "\$@"
  fi
done
exec node "\$@"
SCRIPT
chmod +x "$app/Resources/ghost-node"
cp .build/release/GhostUI "$app/MacOS/GHOST"
cp dist/{GhostCLI,libcapstone.5.dylib} "$app/Resources/"
cp dist/{GhostCLI,libcapstone.5.dylib} "$app/Resources/dist/"
cp -R server node_modules sdk "$app/Resources/"
mkdir -p "$app/Resources/Sources"
cp -R Sources/GhostLua Sources/GhostExec Sources/GhostProof Sources/GhostIntelligence Sources/GhostLanguage Sources/GhostJavaScript Sources/GhostWASM Sources/GhostPython Sources/GhostJVM Sources/GhostVM "$app/Resources/Sources/"
for name in GhostEMU GhostSYM; do
  kind=emu
  if [ "$name" = GhostSYM ]; then kind=sym; fi
  cat > "$app/Resources/$name" <<SCRIPT
#!/bin/sh
exec "\$(dirname "\$0")/ghost-node" "\$(dirname "\$0")/Sources/GhostExec/main.mjs" $kind "\$@"
SCRIPT
  chmod +x "$app/Resources/$name"
done
cat > "$app/Resources/GhostProof" <<SCRIPT
#!/bin/sh
exec "\$(dirname "\$0")/ghost-node" "\$(dirname "\$0")/Sources/GhostProof/cli.mjs" "\$@"
SCRIPT
chmod +x "$app/Resources/GhostProof"
cat > "$app/Resources/GhostLua" <<SCRIPT
#!/bin/sh
exec /bin/sh "\$(dirname "\$0")/Sources/GhostLua/launch.sh" "\$(dirname "\$0")/ghost-node" "\$(dirname "\$0")" "\$@"
SCRIPT
chmod +x "$app/Resources/GhostLua"
cat > "$app/Resources/dist/GhostLua" <<'SCRIPT'
#!/bin/sh
exec "$(dirname "$0")/../GhostLua" "$@"
SCRIPT
chmod +x "$app/Resources/dist/GhostLua"
for name in GhostJavaScript GhostWASM GhostPython GhostJVM; do
  kind=javascript
  if [ "$name" = GhostWASM ]; then kind=wasm; fi
  if [ "$name" = GhostPython ]; then kind=python; fi
  if [ "$name" = GhostJVM ]; then kind=jvm; fi
  cat > "$app/Resources/$name" <<SCRIPT
#!/bin/sh
exec /bin/sh "\$(dirname "\$0")/Sources/GhostLanguage/launch.sh" "\$(dirname "\$0")/ghost-node" "\$(dirname "\$0")" $kind "\$1"
SCRIPT
  chmod +x "$app/Resources/$name"
  cat > "$app/Resources/dist/$name" <<SCRIPT
#!/bin/sh
exec "\$(dirname "\$0")/../$name" "\$@"
SCRIPT
  chmod +x "$app/Resources/dist/$name"
done
for launcher in GhostMCP ghost-project; do
  entry=ghost
  if [ "$launcher" = ghost-project ]; then entry=admin; fi
  cat > "$app/Resources/$launcher" <<SCRIPT
#!/bin/sh
exec "\$(dirname "\$0")/ghost-node" "\$(dirname "\$0")/server/$entry.mjs" "\$@"
SCRIPT
  chmod +x "$app/Resources/$launcher"
done
cat > "$app/Resources/GhostVM" <<'SCRIPT'
#!/bin/sh
case "$1" in
  map|address) action="vm-$1"; shift ;;
  *) echo "Usage: GhostVM map PROJECT | address PROJECT VA [LENGTH]" >&2; exit 2 ;;
esac
exec "$(dirname "$0")/ghost-project" "$action" "$@"
SCRIPT
chmod +x "$app/Resources/GhostVM"
cat > "$app/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>studio.ghost.mac</string>
<key>CFBundleName</key><string>GHOST</string>
<key>CFBundleExecutable</key><string>GHOST</string>
<key>CFBundleShortVersionString</key><string>7.0.0</string>
<key>CFBundleVersion</key><string>7</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
</dict></plist>
PLIST
cp fixtures/proof/memory-disjoint.json "$app/Resources/"
cp -R licenses "$app/Resources/"
codesign --force --deep --sign - "$stage/GHOST.app"
if [ -d dist/GHOST.app ]; then mv dist/GHOST.app "$stage/previous.app"; fi
mv "$stage/GHOST.app" dist/GHOST.app
