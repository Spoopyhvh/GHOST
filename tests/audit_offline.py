"""Run the packaged native and static language readers under a kernel network denial."""
import errno
import hashlib
import json
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[1]
resources = root / "dist/GHOST.app/Contents/Resources"
profile = ["/usr/bin/sandbox-exec", "-p", "(version 1) (allow default) (deny network*)"]

def denied(*cmd):
    return subprocess.check_output([*profile, *cmd], text=True, timeout=15)

# ECONNREFUSED would only prove no listener. Require a permission denial.
probe = """
import errno,socket
try:
    with socket.socket() as s:
        s.connect(('127.0.0.1', 9))
except OSError as e:
    print(e.errno)
else:
    raise SystemExit(1)
"""
code = int(denied("/usr/bin/python3", "-I", "-c", probe))
assert code in {errno.EPERM, errno.EACCES}
results = []
for name, mode, kind in [
    ("branches-arm64", "auto", "Mach-O 64"),
    ("lua-source.lua", "lua", "Lua source"),
    ("jvm/scope17.class", "jvm", "JVM class"),
    ("python/scope311.pyc", "python", "CPython bytecode"),
]:
    path = root / "fixtures" / name
    before = hashlib.sha256(path.read_bytes()).hexdigest()
    result = json.loads(denied(resources / "GhostCLI", path, mode))
    assert result["info"]["format"] == kind, result["info"]
    assert before == hashlib.sha256(path.read_bytes()).hexdigest()
    results.append({"fixture":name, "format":kind, "sha256":before})
print(json.dumps({"deniedSocketErrno":code, "packagedProcesses":results}, indent=2))
