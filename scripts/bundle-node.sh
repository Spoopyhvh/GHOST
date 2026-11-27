#!/bin/bash
set -eu
root=$(cd "$(dirname "$0")/.." && pwd -P)
contents=${1:?Expected the staged GHOST.app/Contents path}
lock="$root/scripts/node-runtime.lock.json"
pin() { /usr/bin/plutil -extract "$1" raw -o - "$lock"; }
version=$(pin version)
platform=$(pin architecture)
archive_name=$(pin archive)
archive_sha=$(pin archiveSha256)
source=$(pin source)

if [ "$(uname -s)" != Darwin ] || [ "$(uname -m)" != "$platform" ]; then
  echo "The GHOST application bundle requires an Apple Silicon macOS build host." >&2
  exit 1
fi

check_hash() {
  local expected=$1 path=$2 actual
  actual=$(/usr/bin/shasum -a 256 < "$path")
  if [ "${actual%% *}" != "$expected" ]; then
    echo "SHA-256 mismatch in the pinned Node runtime input: $path" >&2
    exit 1
  fi
}

cache="$root/.deps/runtime"
archive=${GHOST_NODE_ARCHIVE:-"$cache/$archive_name"}
if [ -z "${GHOST_NODE_ARCHIVE:-}" ] && [ ! -f "$archive" ]; then
  mkdir -p "$cache"
  download=$(mktemp "$cache/.download.XXXXXXXX")
  trap 'rm -f "$download"' EXIT
  /usr/bin/curl --proto '=https' --proto-redir '=https' --tlsv1.2 --fail \
    --location --silent --show-error --retry 2 --connect-timeout 15 \
    --max-time 120 -o "$download" "$source"
  check_hash "$archive_sha" "$download"
  mv "$download" "$archive"
fi
if [ ! -f "$archive" ]; then
  echo "Pinned Node archive missing: $archive" >&2
  exit 1
fi
check_hash "$archive_sha" "$archive"

mkdir -p "$contents/Helpers" "$contents/Resources/licenses"
runtime="$contents/Helpers/node"
notice="$contents/Resources/licenses/Node.js.txt"
archive_dir=${archive_name%.tar.gz}
/usr/bin/tar -xOf "$archive" "$archive_dir/bin/node" > "$runtime"
/usr/bin/tar -xOf "$archive" "$archive_dir/LICENSE" > "$notice"
check_hash "$(pin executableSha256)" "$runtime"
check_hash "$(pin licenseSha256)" "$notice"
chmod 755 "$runtime"

# Sign nested code separately, applying only the entitlement V8 requires.
/usr/bin/codesign --force --sign - --options runtime \
  --entitlements "$root/scripts/node-entitlements.plist" "$runtime"
/usr/bin/codesign --verify --strict "$runtime"
install -m 755 "$root/scripts/ghost-node.sh" "$contents/Resources/ghost-node"
install -m 644 "$lock" "$contents/Resources/node-runtime.lock.json"
identity=$("$contents/Resources/ghost-node" -p '`${process.version} ${process.platform}/${process.arch}`')
test "$identity" = "v$version darwin/$platform"
printf 'Bundled Node %s (archive SHA-256 %s)\n' "$identity" "$archive_sha"
