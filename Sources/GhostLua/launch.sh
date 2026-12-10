#!/bin/sh
set -eu
node_path=$1
root=$2
shift 2
entry="$root/Sources/GhostLua/main.mjs"
case ${1:-} in
  ''|-) exec "$node_path" --permission --allow-fs-read="$root" "$entry" "$@" ;;
esac
input=$1
shift
# The shell opens the input and the helper reads it from stdin, so the helper
# needs no read grant for the input path. Node reads a trailing '*' in a grant
# as a prefix wildcard, which a sample's file name could otherwise widen.
if [ ! -f "$input" ] || [ ! -r "$input" ]; then
  echo '{"error":"Choose a readable regular file"}'
  exit 1
fi
exec "$node_path" --permission --allow-fs-read="$root" "$entry" - "$@" < "$input"
