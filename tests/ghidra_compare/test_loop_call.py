"""An ARM64 loop argument can merge the entry value and a previous call result."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

CLI = os.environ.get("GHOST_TEST_CLI", "dist/GhostCLI")
ASM = """
.text
.p2align 2
.globl _step, _loop
_step:
 add w0, w0, w1
 ret
_loop:
 stp x29, x30, [sp, #-16]!
1:
 mov w1, #3
 bl _step
 cmp w0, #14
 b.lt 1b
 ldp x29, x30, [sp], #16
 ret
"""


def test_loop_call():
    with tempfile.TemporaryDirectory() as folder:
        src, image = (Path(folder) / name for name in ("loop.s", "loop.dylib"))
        src.write_text(ASM)
        subprocess.run(["clang", "-arch", "arm64", "-dynamiclib", src, "-o", image], check=True)
        report = json.loads(subprocess.check_output([CLI, image, "--best-effort"]))
        fn, = (f for f in report["functions"] if f["name"] == "_loop")
        line, = (l for l in fn["semantic"]["bestEffort"]["lines"] if "call" in l)
        args = line["call"]["arguments"]
        assert [(a["register"], a["evidence"]) for a in args] == [
            ("x0", "possible"), ("x1", "likely")], line
        assert "__call(x0 /* possible */, x1 /* likely */)" in line["text"]
        assert line["confidence"] == "unverified" and args[0]["confidence"] == "inferred"


if __name__ == "__main__":
    test_loop_call()
    print("PASS loop-carried ARM64 call argument from entry or an earlier result")
