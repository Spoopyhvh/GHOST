"""A scalar result is not a full model when callers read other results."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

CLI = os.environ.get("GHOST_TEST_CLI", Path(__file__).resolve().parents[1] / "dist/GhostCLI")


def caller(name, helper, *after):
    return "\n".join([f"_{name}:", " stp x29,x30,[sp,#-16]!", f" bl _{helper}", *after,
                      " ldp x29,x30,[sp],#16", " ret"])


asm = "\n".join([""".p2align 2
.globl _main, _extra, _flags, _passed, _reader, _dead, _afterwards, _plain, _alone
.globl _use_extra, _use_flags, _use_passed, _use_dead, _use_afterwards, _use_plain
_main:
 mov w0,#0
 ret
_extra:
 sub x9,x9,#2
 ret
_flags:
 cmp x9,x2
 ret
_passed:
 add x10,x10,#4
 ret
_reader:
 add x0,x0,x10
 ret
_dead:
 sub x9,x9,#2
 ret
_afterwards:
 sub x9,x9,#2
 ret
_plain:
 add x0,x0,x1
 ret
_alone:
 sub x9,x9,#2
 ret""",
    caller("use_extra", "extra", " add x0,x0,x9"),
    caller("use_flags", "flags", " cset w0,hi"),
    caller("use_passed", "passed", " bl _reader"),
    caller("use_dead", "dead", " mov x9,x1", " add x0,x0,x9"),
    caller("use_afterwards", "afterwards", " blr x4", " add x0,x0,x9"),
    caller("use_plain", "plain", " add x0,x0,#1"), ""])

with tempfile.TemporaryDirectory() as folder:
    source, program = Path(folder) / "main.s", Path(folder) / "program"
    source.write_text(asm)
    subprocess.run(["clang", "-arch", "arm64", source, "-o", program], check=True)
    names = {line.split()[-1].lstrip("_"): int(line.split()[0], 16) for line in
             subprocess.check_output(["nm", program], text=True).splitlines() if len(line.split()) == 3}
    # Keep the symbols: _alone has no caller, so nothing else marks its start.
    reports = [json.loads(subprocess.check_output([CLI, program, *flags])) for flags in ((), ("--best-effort",))]

for report in reports:
    found = {int(f["address"], 16): f["semantic"] for f in report["functions"]}
    # Read by the caller, as a condition, or by the next function called.
    for name, reg, where in (("extra", "x9", names["use_extra"] + 8),
                             ("flags", "the condition flags", names["use_flags"] + 8),
                             ("passed", "x10", names["reader"])):
        got = found[names[name]]
        assert got["status"] == "partial" and got["lines"] == [] and got["normalizedDigest"] is None, (name, got)
        assert got["diagnostics"] == [{"address": hex(names[name]), "reason":
            f"The scalar result omits {reg}, which is read after a direct call at {hex(where)}"}], got["diagnostics"]
    # Overwritten first, unknown after another call, returned in x0, or never called.
    for name in ("dead", "afterwards", "plain", "alone"):
        got = found[names[name]]
        assert got["status"] == "modeled" and not got["diagnostics"], (name, got["diagnostics"])

best = {int(f["address"], 16): f["semantic"] for f in reports[1]["functions"]}
for name, reg in (("extra", "x9"), ("flags", "flags"), ("passed", "x10")):
    body = best[names[name]]["bestEffort"]
    assert reg in body["extraState"]["outputs"], body
    assert any(l["text"].strip().startswith(reg + " = ") for l in body["lines"]), body["lines"]
    assert body["lines"][-1]["confidence"] != "modeled"
print("PASS modeled status requires every result that a direct caller reads")
