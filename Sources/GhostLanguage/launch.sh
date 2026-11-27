#!/bin/sh
set -eu
node_path=$1
root=$2
kind=$3
input=$4
entry="$root/Sources/GhostLanguage/main.mjs"
if [ "$input" = "-" ]; then
  exec "$node_path" --permission --allow-fs-read="$root" "$entry" "$kind" "$input"
fi
exec "$node_path" --permission --allow-fs-read="$root" --allow-fs-read="$input" "$entry" "$kind" "$input"
