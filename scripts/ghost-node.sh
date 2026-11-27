#!/bin/sh
set -eu
here=$(cd -P "$(/usr/bin/dirname "$0")" >/dev/null && /bin/pwd -P)
runtime="$here/../Helpers/node"
if [ ! -x "$runtime" ]; then
  echo "The bundled GHOST runtime is missing. Restore GHOST.app from its archive." >&2
  exit 1
fi

# Apply Ghost's explicit launch flags before loading any JavaScript. Inherited
# Node options can preload arbitrary modules or write to an inherited cache.
unset NODE_OPTIONS NODE_PATH NODE_COMPILE_CACHE
exec "$runtime" "$@"
