"""Apple ARM64 variadic stack slots can hold raw double bits."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

CLI = os.environ.get("GHOST_TEST_CLI", Path(__file__).resolve().parents[1] / "dist/GhostCLI")
cases = {
    "address": ("add x2,x29,#16", "str d0,[sp]"),
    "load": ("ldr x2,[sp,#32]", "str d0,[sp]"),
    "plain": ("mov x2,x0", "str d0,[sp]"),
    "local": ("ldr x2,[sp,#8]", "str d0,[sp]"),
    "narrow": ("add x2,x29,#16", "str s0,[sp]"),
    "later": ("ldr x2,[sp,#40]", "str d0,[sp]"),
}
with tempfile.TemporaryDirectory(prefix="ghost-arm-varargs-") as tmp:
    asm, program = Path(tmp) / "example.s", Path(tmp) / "example"
    asm.write_text(".p2align 2\n.globl _main\n_main: mov w0,#0\n ret\n" + "".join(f"""
.globl _callee_{name}, _caller_{name}
_callee_{name}:
 sub sp,sp,#32
 stp x29,x30,[sp,#16]
 add x29,sp,#16
 {read}
 mov x0,x2
 ldp x29,x30,[sp,#16]
 add sp,sp,#32
 ret
_caller_{name}:
 sub sp,sp,#32
 stp x29,x30,[sp,#16]
 ldr d0,[x0]
 {store}
 bl _callee_{name}
 ldp x29,x30,[sp,#16]
 add sp,sp,#32
 ret
""" for name, (read, store) in cases.items()))
    subprocess.run(["clang", "-arch", "arm64", asm, "-o", program], check=True)
    report = json.loads(subprocess.check_output([CLI, program, "--best-effort"]))
    for name in cases:
        f = next(f for f in report["functions"] if f["name"].lstrip("_") == "caller_" + name)
        [row] = [line for line in f["semantic"]["bestEffort"]["lines"] if "call" in line]
        assert row["confidence"] == "unverified"
        slots = row["call"]["stackArguments"]
        if name in ("address", "load"):
            assert len(slots) == 1 and "*(uint64_t *)(sp)" in row["text"], row
            slot = slots[0]
            assert (slot["offset"], slot["bytes"], slot["evidence"], slot["confidence"]) == (0, 8, "possible", "inferred")
        else:
            assert not slots and row["call"]["stackArgumentsMayBeMissing"], row
print("PASS ARM64 SIMD stack arguments with callee evidence")
