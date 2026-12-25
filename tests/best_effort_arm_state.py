"""Direct ARM64 callers can consume more than the C result registers."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

CLI = os.environ.get("GHOST_TEST_CLI", Path(__file__).resolve().parents[1] / "dist/GhostCLI")
asm = """
.p2align 2
.globl _main
_main:
 mov w0,#0
 ret
.globl _compare, _use, _kill, _later, _forward, _via, _take, _restore, _exit_to_restore
_compare:
 ldr w9,[x8]
 cmp w9,w2
 ret
_use:
 stp x29,x30,[sp,#-16]!
 bl _compare
 b.ne 1f
 add x0,x9,x0
1:
 ldp x29,x30,[sp],#16
 ret
_kill:
 stp x29,x30,[sp,#-16]!
 bl _compare
 lsr x9,x1,#1
 cmp x9,x2
 b.eq 1f
 mov x0,x9
1:
 ldp x29,x30,[sp],#16
 ret
_later:
 stp x29,x30,[sp,#-16]!
 bl _compare
 blr x4
 mov x0,x9
 ldp x29,x30,[sp],#16
 ret
_forward:
 mov x4,x3
 mov x1,x2
 mov x0,sp
 ret
_via:
 stp x29,x30,[sp,#-16]!
 bl _forward
 bl _take
 ldp x29,x30,[sp],#16
 ret
_take:
 add x0,x0,x4
 add x0,x0,x1
 ret
_restore:
 ldp x20,x19,[sp],#16
 ret
_exit_to_restore:
 stp x20,x19,[sp,#-16]!
 mov x19,x0
 b _restore
"""
with tempfile.TemporaryDirectory() as folder:
    source, program = Path(folder) / "main.s", Path(folder) / "program"
    source.write_text(asm)
    subprocess.run(["clang", "-arch", "arm64", source, "-o", program], check=True)
    names = {line.split()[-1].lstrip("_"):hex(int(line.split()[0],16)) for line in
             subprocess.check_output(["nm", program],text=True).splitlines() if len(line.split()) == 3}
    subprocess.run(["strip", program], check=True)
    report = json.loads(subprocess.check_output([CLI, program, "--best-effort"]))
    fs = {f["address"]:f["semantic"] for f in report["functions"]}
    def body(name):
        return fs[names[name]]["bestEffort"]
    def site(name):
        return next(l for l in body(name)["lines"] if "call" in l)
    helper = body("compare")
    state = helper["extraState"]
    assert set(state["outputs"]) == {"x9", "flags"} and state["inputs"] == ["x8"], state
    assert state["confidence"] == "inferred"
    assert state["producers"]["x9"] == names["compare"]
    assert state["inputReads"]["x8"] == names["compare"]
    assert state["consumers"]["flags"] == hex(int(names["use"], 16) + 8)
    assert state["consumers"]["x9"] == hex(int(names["use"], 16) + 12)
    assert "flags = " in "\n".join(l["text"] for l in helper["lines"])
    assert helper["lines"][-1]["confidence"] == "inferred"
    assert set(site("use")["call"]["extraState"]["outputs"]) == {"x9", "flags"}
    for n in ("kill", "later"):
        assert not site(n)["call"].get("extraState", {}).get("outputs"), site(n)
    assert {"x1", "x4"} <= set(body("forward")["extraState"]["outputs"])
    assert "x4" in site("via")["call"]["extraState"]["outputs"]
    assert body("restore")["extraState"]["kind"] == "epilogue"
    [jump] = [l for l in body("exit_to_restore")["lines"] if "epilogue" in l["text"]]
    assert "call" not in jump and jump["confidence"] == "unverified"
    assert "sp" in jump["extraState"]["outputs"]
print("PASS ARM64 observed helper inputs, outputs, flags and caller frame")
