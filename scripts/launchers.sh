#!/bin/bash
set -eu
cd -P "$(dirname "$0")/.."
root="$PWD"
node_path=$(command -v node)
for name in GhostMCP ghost-project; do
  entry=ghost
  if [ "$name" = ghost-project ]; then entry=admin; fi
  cat > "dist/$name" <<SCRIPT
#!/bin/sh
exec "$node_path" "$root/server/$entry.mjs" "\$@"
SCRIPT
  chmod +x "dist/$name"
done
cat > dist/GhostLua <<SCRIPT
#!/bin/sh
exec /bin/sh "$root/Sources/GhostLua/launch.sh" "$node_path" "$root" "\$@"
SCRIPT
chmod +x dist/GhostLua
for name in GhostEMU GhostSYM; do
  kind=emu
  if [ "$name" = GhostSYM ]; then kind=sym; fi
  cat > "dist/$name" <<SCRIPT
#!/bin/sh
exec "$node_path" "$root/Sources/GhostExec/main.mjs" $kind "\$@"
SCRIPT
  chmod +x "dist/$name"
done
cat > dist/GhostProof <<SCRIPT
#!/bin/sh
exec "$node_path" "$root/Sources/GhostProof/cli.mjs" "\$@"
SCRIPT
cat > dist/GhostEMULab <<SCRIPT
#!/bin/sh
exec "$root/.deps/bin/python" -I "$root/Sources/GhostEMU/lab.py" "\$@"
SCRIPT
chmod +x dist/GhostProof dist/GhostEMULab
for name in GhostJavaScript GhostWASM GhostPython GhostJVM GhostJAR; do
  kind=javascript
  if [ "$name" = GhostWASM ]; then kind=wasm; fi
  if [ "$name" = GhostPython ]; then kind=python; fi
  if [ "$name" = GhostJAR ]; then kind=jar; fi
  if [ "$name" = GhostJVM ]; then kind=jvm; fi
  cat > "dist/$name" <<SCRIPT
#!/bin/sh
exec /bin/sh "$root/Sources/GhostLanguage/launch.sh" "$node_path" "$root" $kind "\$1"
SCRIPT
  chmod +x "dist/$name"
done
cat > dist/GhostLab <<SCRIPT
#!/bin/sh
exec "$node_path" "$root/scripts/lab-report.mjs" "\$@"
SCRIPT
cat > dist/GhostVM <<SCRIPT
#!/bin/sh
case "\$1" in
  map|address) action="vm-\$1"; shift ;;
  *) echo "Usage: GhostVM map PROJECT | address PROJECT VA [LENGTH]" >&2; exit 2 ;;
esac
exec "$root/dist/ghost-project" "\$action" "\$@"
SCRIPT
chmod +x dist/GhostLab dist/GhostVM
cat > dist/codex.toml <<TOML
[mcp_servers.ghost]
command = "$root/dist/GhostMCP"
startup_timeout_sec = 15
tool_timeout_sec = 30
TOML
