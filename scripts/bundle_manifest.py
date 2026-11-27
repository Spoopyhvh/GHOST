"""Emit a stable inventory of the shipped payload, including executable bits and symlink targets."""
import hashlib
import json
import os
from pathlib import Path
import sys

root = Path(sys.argv[1])
if not (root / "Contents/MacOS/GHOST").is_file():
    sys.exit("Expected a built GHOST.app")
rows = {}
for entry in sorted(root.rglob("*")):
    if entry.is_symlink():
        item = {"target": os.readlink(entry)}
    elif entry.is_file():
        h = hashlib.sha256()
        with entry.open("rb") as src:
            for chunk in iter(lambda: src.read(1024 * 1024), b""):
                h.update(chunk)
        item = {"sha256": h.hexdigest(), "executable": bool(entry.stat().st_mode & 0o111)}
    else:
        continue
    rows[entry.relative_to(root).as_posix()] = item
json.dump(rows, sys.stdout, sort_keys=True, indent=1)
print()
