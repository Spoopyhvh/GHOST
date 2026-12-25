"""Look past a long fallthrough without assuming every live register survives."""
import json
import subprocess
import tempfile
from pathlib import Path

from compare import CLI

asm = """
.globl _main, _helper
_helper:
 mov x9, x0
 mov x11, x1
 mov x12, x2
 ret
_main:
 bl _helper
 add x0, x9, x0
 cbz x0, 1f
 .rept 200
 add x0, x0, #1
 .endr
 ret
1:
 mov x12, #0
 add x0, x11, x12
 ret
"""
with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp) / "program"
    subprocess.run(["clang", "-arch", "arm64", "-x", "assembler", "-", "-o", path],
                   input=asm, text=True, check=True)
    report = json.loads(subprocess.check_output([CLI, path, "--best-effort"]))
    helper = next(f for f in report["functions"] if f["name"].strip("_") == "helper")
    state = helper["semantic"]["bestEffort"]["extraState"]
    assert set(state["outputs"]) == {"x9", "x11"}, state
    assert state["confidence"] == "inferred"
print("PASS bounded forward caller reads respect intervening writes")
