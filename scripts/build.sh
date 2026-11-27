#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
scripts/core.sh
npm ci --prefer-offline --ignore-scripts --no-audit
scripts/launchers.sh
swift build --disable-sandbox -c release -debug-info-format none
app=dist/GHOST.app/Contents
mkdir -p "$app/MacOS" "$app/Resources/dist"
cp .build/release/GhostUI "$app/MacOS/GHOST"
cp dist/{GhostCLI,libcapstone.5.dylib} "$app/Resources/"
cp dist/{GhostCLI,libcapstone.5.dylib} "$app/Resources/dist/"
cp -R server node_modules "$app/Resources/"
for launcher in GhostMCP ghost-project; do
  entry=ghost
  if [ "$launcher" = ghost-project ]; then entry=admin; fi
  cat > "$app/Resources/$launcher" <<SCRIPT
#!/bin/sh
exec "$(command -v node)" "\$(dirname "\$0")/server/$entry.mjs" "\$@"
SCRIPT
  chmod +x "$app/Resources/$launcher"
done
cat > "$app/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>studio.ghost.mac</string>
<key>CFBundleName</key><string>GHOST</string>
<key>CFBundleExecutable</key><string>GHOST</string>
<key>CFBundleShortVersionString</key><string>2.0.0</string>
<key>CFBundleVersion</key><string>2</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
</dict></plist>
PLIST
cp -R licenses "$app/Resources/"
codesign --force --deep --sign - dist/GHOST.app
