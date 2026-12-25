"""An adjacent spill, unsigned guard and signed table entries must agree."""
from pathlib import Path
import subprocess
import tempfile

from compare import Ghost, HERE, QUIET
from test_switch_replay import MAIN

ASM = """
.text
.globl _choose
_choose:
 sub sp,sp,#16
 str x0,[sp]
 subs x0,x0,#2
 b.hi Ldefault
 ldr x11,[sp]
Lbase:
 adrp x10,Ltable@PAGE
 add x10,x10,Ltable@PAGEOFF
Lorigin:
 adr x8,Lorigin
 ldrsw x9,[x10,x11,lsl #2]
 add x8,x8,x9
 br x8
Lfirst:
 mov x0,#21
 b Lexit
Lsecond:
 mov x0,#42
 b Lexit
Ldefault:
 mov x0,#99
Lexit:
 add sp,sp,#16
 ret
.section __TEXT,__const
.p2align 2
Ltable:
 .long Lfirst-Lorigin,Lsecond-Lorigin,Lfirst-Lorigin
"""


def test_arm_switch():
    with tempfile.TemporaryDirectory() as folder:
        p = Path(folder)
        asm, main, exe, spawn, library = (p / n for n in ("switch.s", "main.c", "program", "spawn", "test.dylib"))
        main.write_text(MAIN)
        subprocess.run(["clang", HERE / "spawn.c", "-o", spawn], check=True)

        def build(source):
            asm.write_text(source)
            subprocess.run(["clang", "-arch", "arm64", asm, main, "-o", exe], check=True)
            g = Ghost(exe, "arm64", p)
            a, = [a for a, f in g.functions.items() if f["name"] == "_choose"]
            return g, a

        def run(body):
            subprocess.run(["clang", "-arch", "arm64", "-O1", *QUIET, "-I", HERE, "-dynamiclib",
                            "-x", "c", "-", "-o", library], input=body, text=True, check=True)
            return subprocess.run([spawn, library, "", "", exe]).returncode

        g, a = build(ASM)
        assert not g.unknown(a), g.text(a)
        line, = [l for l in g.lines(a) if l.get("checkedDispatch")]
        assert line["confidence"] == "unverified" and "__jump();" in line["text"]
        body, = g.sources(a)
        assert run(body) == 0
        assert run(body.replace("42ull", "43ull")) == 1
        for damaged in (ASM.replace("ldr x11,[sp]", "ldr x11,[sp,#8]"),
                        ASM.replace("subs x0,x0", "subs x0,x1"),
                        ASM.replace("b.hi", "b.gt"),
                        ASM.replace("str x0", "cbz x1,Lbase\n str x0"),
                        ASM.replace("Lsecond-Lorigin", "Lbase-Lorigin"),
                        ASM.replace("Lsecond-Lorigin", "0x7fffffff")):
            g, a = build(damaged)
            assert "__jump" in g.unknown(a), g.text(a)


if __name__ == "__main__":
    test_arm_switch()
    print("PASS checked ARM64 word-offset dispatch, damaged spills, guards and targets")
