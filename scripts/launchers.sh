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
cat > dist/codex.toml <<TOML
[mcp_servers.ghost]
command = "$root/dist/GhostMCP"
startup_timeout_sec = 15
tool_timeout_sec = 30
TOML
