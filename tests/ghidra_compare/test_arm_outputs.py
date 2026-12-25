"""An outlined helper must supply the caller's flags and actual stack effects."""
from pathlib import Path
import subprocess
import tempfile

from compare import ENTRY, Ghost, HERE, QUIET


def helper(instructions, body, inputs, outputs):
    ghost = Ghost.__new__(Ghost)
    ghost.arch = "arm64"
    lines, ops = [], []
    for i, ((mnemonic, operands, reads, writes), (kind, text)) in enumerate(zip(instructions, body)):
        address = hex(i * 4)
        ops.append(dict(address=address, mnemonic=mnemonic, operands=operands, size=4,
                        flow="return" if mnemonic == "ret" else "next", reads=reads, writes=writes))
        lines.append(dict(ir=kind, address=address, text=text))
    ghost.report = {"instructions": ops}
    prologue = [dict(ir="variable", text=f"uint64_t {r} = in_{r};") for r in ["x0", *inputs]]
    if "flags" in outputs:
        prologue.append(dict(ir="variable", text="flags_t flags;"))
    ghost.lines = lambda _: prologue + lines
    state = dict(inputs=inputs, outputs=outputs, confidence="inferred", callers=["0x100"],
                 kind="leaf", producers={r: hex(4 * (len(ops) - 2)) for r in outputs})
    ghost.functions = {0: {"end": hex(4 * len(ops)), "semantic": {
        "status": "partial", "bestEffort": {"extraState": state}}}}
    return ghost


def check(source, bridge, expected):
    program = """
#include <signal.h>
static void trap(int sig) { _Exit(42); }
extern int observe(void);
int main(void) {
    signal(SIGILL, trap);
    signal(SIGTRAP, trap);
    return observe();
}
"""
    with tempfile.TemporaryDirectory() as folder:
        p = Path(folder)
        (p / "entry.s").write_text(".globl _observe\n.p2align 2\n_observe:\n" + bridge + ENTRY["arm64"])
        (p / "test.c").write_text(source + program)
        subprocess.run(["clang", "-arch", "arm64", "-O1", *QUIET, "-I", HERE, p / "test.c",
                        p / "entry.s", "-o", p / "test"], check=True)
        assert subprocess.run([p / "test"]).returncode == expected


def test_outputs():
    ret = ("ret", "", [], [])
    end = ("return.u64", "return x0;")
    flags = helper([("cmp", "x8, #7", ["x8"], ["nzcv"]), ret],
                   [("integer-flags.u64", "flags = x8 == 7 ? 6 : 0;"), end], ["x8"], ["flags"])
    bridge = """
 stp x29, x30, [sp, #-16]!
 mov x8, #7
 cmp x8, #8
 bl _recovered_entry
 mrs x0, NZCV
 lsr x0, x0, #28
 sub x0, x0, #6
 ldp x29, x30, [sp], #16
 ret
"""
    source = flags.sources(0)[0]
    assert "_recovered_leaf" in source
    check(source, bridge, 0)
    check(source.replace("? 6 :", "? 7 :"), bridge, 1)

    frame = helper([("add", "sp, sp, #0x10", ["sp"], ["sp"]), ret],
                   [("add.u64", "sp = sp + 16;"), end], ["sp"], ["sp"])
    bridge = """
 stp x19, x30, [sp, #-16]!
 mov x19, sp
 sub sp, sp, #16
 bl _recovered_entry
 cmp sp, x19
 cset w0, ne
 mov sp, x19
 ldp x19, x30, [sp], #16
 ret
"""
    source = frame.sources(0)[0]
    assert "_recovered_leaf" in source
    check(source, bridge, 0)
    # A bad emitted adjustment must fail before the host stack moves.
    check(source.replace("sp = sp + 16;", "sp = sp + 32;"), bridge, 42)
    frame.report["instructions"][0]["operands"] = "sp, sp, x7"
    assert "_recovered_leaf" not in frame.sources(0)[0]
    frame.report["instructions"][0]["operands"] = "sp, sp, #0x10"
    del frame.functions[0]["semantic"]["bestEffort"]["extraState"]
    assert "_recovered_leaf" not in frame.sources(0)[0]


def test_frame_stores():
    frame = helper([("str", "x0, [sp]", ["x0", "sp"], []),
                    ("stur", "x0, [x29, #-8]", ["x0", "fp"], []),
                    ("ret", "", [], [])],
                   [("memory.store", "*(uint64_t *)(sp) = x0;"),
                    ("memory.store", "*(uint64_t *)(x29 - 8) = x0;"),
                    ("return.u64", "return x0;")], ["sp", "x29"], [])
    bridge = """
 stp x29, x30, [sp, #-16]!
 mov x29, sp
 stp xzr, xzr, [sp, #-16]!
 mov x0, #7
 bl _recovered_entry
 ldp x8, x9, [sp], #16
 add x0, x8, x9
 sub x0, x0, #14
 ldp x29, x30, [sp], #16
 ret
"""
    source = frame.sources(0)[0]
    assert "_recovered_leaf" in source
    check(source, bridge, 0)
    for location in ("sp", "x29 - 8"):
        statement = f"*(uint64_t *)({location}) = x0;"
        assert statement in source
        check(source.replace(statement, statement.replace("= x0;", "= x0 + 1;")), bridge, 1)


if __name__ == "__main__":
    test_outputs()
    test_frame_stores()
    print("PASS ARM64 replay detects incorrect NZCV, SP adjustments and caller frame stores")
