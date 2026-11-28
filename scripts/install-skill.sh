#!/bin/sh
# Install or remove the GHOST analysis skill for Codex or Claude Code.
#   scripts/install-skill.sh codex|claude-code [--remove]
# Codex user skills live in ~/.agents/skills, Claude Code skills in ~/.claude/skills.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
client=${1:-}
case "$client" in
  codex) dest="$HOME/.agents/skills/ghost-analysis" ;;
  claude-code) dest="$HOME/.claude/skills/ghost-analysis" ;;
  *) echo "usage: $0 codex|claude-code [--remove]" >&2; exit 2 ;;
esac
if [ "${2:-}" = "--remove" ]; then
  if [ -f "$dest/SKILL.md" ] && grep -q '^name: ghost-analysis$' "$dest/SKILL.md"; then
    rm -r "$dest"
    echo "Removed $dest"
  else
    echo "No GHOST skill at $dest"
  fi
  exit 0
fi
mkdir -p "$dest/references"
cp "$here/skills/$client/ghost-analysis/SKILL.md" "$dest/SKILL.md"
cp "$here/skills/codex/ghost-analysis/references/"*.md "$dest/references/"
echo "Installed $dest"
