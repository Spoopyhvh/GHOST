"""A dynamic stack access weakens slot evidence without erasing a known variadic ABI."""
import json
from pathlib import Path
import subprocess
import tempfile

from compare import CLI

cases = {"scan": ("_sscanf", "stp x8,x9,[sp]"),
         "print": ("___sprintf_chk", "stp x8,x9,[sp]"),
         "ordinary": ("_strcmp", "stp x8,x9,[sp]"),
         "gap": ("_sscanf", "str x9,[sp,#8]"),
         "local": ("_sscanf", "str x8,[sp]\n ldr x8,[sp]")}
asm = ".p2align 2\n.globl _main\n_main: mov w0,#0\n ret\n" + "".join(f"""
.globl _{name}
_{name}:
 sub sp,sp,#96
 stp x29,x30,[sp,#80]
 add x8,sp,#32
 add x9,sp,#64
 ldrb w10,[x8,x4]
 {store}
 mov x0,x8
 mov x1,x9
 mov x2,#32
 mov x3,x9
 bl {target}
 ldp x29,x30,[sp,#80]
 add sp,sp,#96
 ret
""" for name, (target, store) in cases.items())
with tempfile.TemporaryDirectory() as folder:
    program = Path(folder) / "program"
    subprocess.run(["clang", "-arch", "arm64", "-x", "assembler", "-", "-o", program],
                   input=asm, text=True, check=True)
    report = json.loads(subprocess.check_output([CLI, program, "--best-effort"]))
    for name in cases:
        f, = [f for f in report["functions"] if f["name"] == "_" + name]
        line, = [l for l in f["semantic"]["bestEffort"]["lines"] if "call" in l]
        assert line["confidence"] == "unverified"
        slots = line["call"]["stackArguments"]
        want = [0, 8] if name in ("scan", "print") else []
        assert [s["offset"] for s in slots] == want, (name, slots)
        assert all(s["evidence"] == "possible" and s["bytes"] == 8 for s in slots)
print("PASS ARM64 formatted I/O slots with dynamic accesses, gaps and local reloads")
