"""Little-endian ARM64 ST1 stores one lane at the old pointer, then advances it."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

CLI = os.environ.get("GHOST_TEST_CLI", "dist/GhostCLI")
ASM = """
.text
.p2align 2
.globl _low, _high, _multiple
_low:
 movi v0.2s, #1, lsl #16
 mov x8, #3
 st1 {v0.s}[0], [x0], x8
 ret
_high:
 st1 {v0.s}[1], [x0], x1
 ret
_multiple:
 st1 {v0.4s, v1.4s}, [x0], x1
 ret
"""


def test_lane_store():
    with tempfile.TemporaryDirectory() as tmp:
        image = Path(tmp) / "store.dylib"
        subprocess.run(["clang", "-arch", "arm64", "-dynamiclib", "-x", "assembler", "-", "-o", image],
                       input=ASM, text=True, check=True)
        report = json.loads(subprocess.check_output([CLI, image, "--best-effort"]))
    bodies = {f["name"]: f["semantic"]["bestEffort"]["lines"] for f in report["functions"]
              if f["name"] in ("_low", "_high", "_multiple")}
    lines = [line["text"].strip() for line in bodies["_low"]]
    i = lines.index("memcpy((void *)(x0), &v0, 4);")
    assert lines[i+1:i+3] == ["x0 = x0 + x8;", "return x0;"], lines
    assert "x8 = 3ull;" in lines[:i] and "v0 = 281474976776192ull;" in lines[:i], lines
    for name in ("_high", "_multiple"):
        assert any("__st1(" in line["text"] and line["confidence"] == "unverified"
                   for line in bodies[name]), bodies[name]


if __name__ == "__main__":
    test_lane_store()
    print("PASS ARM64 ST1 low lane and register writeback, refusing other lane shapes")
