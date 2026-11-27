#!/bin/sh
set -eu
node_path=$1
root=$2
shift 2
entry="$root/Sources/GhostLua/main.mjs"
case ${1:-} in
  ''|-) exec "$node_path" --permission --allow-fs-read="$root" "$entry" "$@" ;;
  *) exec "$node_path" --permission --allow-fs-read="$root" --allow-fs-read="$1" "$entry" "$@" ;;
esac
