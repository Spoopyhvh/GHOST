"""Exercise ARM64 indirect results in both directions and reject a stale x8."""
from pathlib import Path
import subprocess
import tempfile

import compare as c
from fresh_native import original


def exercise(p, spawn):
    arch = "arm64"
    facts, symbols = c.truth(p), c.truth_symbols(p)
    slot = hex(symbols["_harness_slot"])
    expected = original(spawn, p)
    (p / "entry.s").write_text(c.ENTRY[arch])
    c.need(c.run("clang", "-arch", arch, "-c", p / "entry.s", "-o", p / "entry.o"))
    for name in ("consume", "triple"):
        a = symbols["_" + name]
        tool = c.Ghost(p / "program", arch, p.parent)
        program = c.patched(p, facts, symbols, a, arch)
        if name == "consume":
            line, = [l for l in tool.lines(a) if "call" in l]
            assert line["confidence"] == "unverified"
            assert line["call"]["indirectResult"]["register"] == "x8"
            assert "x8 /* possible */" in line["text"]
        else:
            line, = [l for l in tool.lines(a) if "x9 + 16" in l["text"]]
        assert c.attempt(tool, spawn, p, program, slot, a, arch, expected)["matched"]
        if name == "consume":
            line["text"] = line["text"].replace("x8 /* possible */", "x7 /* possible */")
            assert "#error" in tool.sources(a)[0]
        else:
            line["text"] = line["text"].split(" = ")[0] + " = 0;"
            bad = c.attempt(tool, spawn, p, program, slot, a, arch, expected)
            assert bad["compiled"] and not bad["matched"]


def reject_stale(p):
    asm = """
.globl _main, _helper
_main:
 sub sp,sp,#32
 mov x8,sp
 bl _helper
 add sp,sp,#32
 ret
_helper:
 mov x9,x8
 mov x9,x1
 str x0,[x9]
 ret
"""
    image = p / "stale"
    subprocess.run(["clang", "-arch", "arm64", "-x", "assembler", "-", "-o", image],
                   input=asm, text=True, check=True)
    g = c.Ghost(image, "arm64", p)
    a, = [a for a, f in g.functions.items() if f["name"] == "_main"]
    call, = [l["call"] for l in g.lines(a) if "call" in l]
    assert "indirectResult" not in call


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        c.SOURCES = {"abi": (None, None, None, ["cases"], [])}
        spawn = work / "spawn"
        c.need(c.run("clang", "-O1", c.HERE / "spawn.c", "-o", spawn))
        exercise(c.build(work, c.HERE, "abi", "arm64", "O0"), spawn)
        reject_stale(work)
    print("PASS ARM64 indirect result pointer, wrong result, missing operand and overwritten alias")
