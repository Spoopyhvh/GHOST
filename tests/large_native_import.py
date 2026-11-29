"""Exercise packaged native import and private save at the exact file-size boundary."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
tools = Path(os.environ.get("GHOST_TEST_RESOURCES", root / "dist/GHOST.app/Contents/Resources"))
limit = 128 * 1024 * 1024
with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp) / "sample"
    shutil.copyfile(root / "fixtures/branches-arm64", path)
    with path.open("r+b") as sample:
        sample.seek(limit - 1)
        sample.write(b"!")
    digest = hashlib.sha256(b"auto|0|")
    with path.open("rb") as sample:
        for block in iter(lambda: sample.read(1024 * 1024), b""):
            digest.update(block)
    expected = digest.hexdigest()
    env = dict(os.environ, GHOST_STORE=tmp, GHOST_EXPECT_ID=expected)
    assert json.loads(subprocess.check_output([tools / "GhostCLI", path]))["functions"]
    saved = subprocess.check_output([tools / "ghost-project", "save", path], env=env, text=True)
    assert saved.strip() == expected
    with sqlite3.connect(Path(tmp) / "projects.sqlite3") as db:
        row = db.execute("SELECT length(source), substr(source,-1), approved FROM projects WHERE id=?",
                         (expected,)).fetchone()
        assert row == (limit, b"!", 0), row
    with path.open("ab") as sample:
        sample.write(b"!")
    for command in ([tools / "GhostCLI", path], [tools / "ghost-project", "save", path]):
        rejected = subprocess.run(command, env=env, capture_output=True)
        assert rejected.returncode and b"128 MiB" in rejected.stderr, rejected.stderr
print("128 MiB native import and private save passed; limit + 1 rejected")
