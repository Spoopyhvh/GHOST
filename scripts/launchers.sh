#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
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
cat > dist/codex.toml <<TOML
[mcp_servers.ghost]
command = "$root/dist/GhostMCP"
startup_timeout_sec = 15
tool_timeout_sec = 30
TOML
