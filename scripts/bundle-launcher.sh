#!/bin/sh
set -eu

here=$(cd -P "$(/usr/bin/dirname "$0")" >/dev/null && /bin/pwd -P)
# GhostCLI in the private dist directory invokes sibling language launchers.
case "$here" in */dist) here=${here%/dist} ;; esac
node="$here/ghost-node"
kind=${0##*/}
case "$kind" in
  GhostMCP) exec "$node" "$here/server/ghost.mjs" "$@" ;;
  ghost-project) exec "$node" "$here/server/admin.mjs" "$@" ;;
  GhostProof) exec "$node" "$here/Sources/GhostProof/cli.mjs" "$@" ;;
  GhostEMU) exec "$node" "$here/Sources/GhostExec/main.mjs" emu "$@" ;;
  GhostSYM) exec "$node" "$here/Sources/GhostExec/main.mjs" sym "$@" ;;
  GhostLua) exec /bin/sh "$here/Sources/GhostLua/launch.sh" "$node" "$here" "$@" ;;
  GhostVM)
    case "${1:-}" in
      map|address) action="vm-$1"; shift ;;
      *) echo "Usage: GhostVM map PROJECT | address PROJECT VA [LENGTH]" >&2; exit 2 ;;
    esac
    exec "$here/ghost-project" "$action" "$@"
    ;;
  GhostJavaScript) kind=javascript ;;
  GhostWASM) kind=wasm ;;
  GhostPython) kind=python ;;
  GhostJAR) kind=jar ;;
  GhostJVM) kind=jvm ;;
  *) echo "Unknown GHOST launcher: $kind" >&2; exit 2 ;;
esac
exec /bin/sh "$here/Sources/GhostLanguage/launch.sh" "$node" "$here" "$kind" "${1:?Expected an input file}"
