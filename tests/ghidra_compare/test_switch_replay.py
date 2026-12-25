"""Replay a checked x86 table, exercise ADD flags and reject damaged evidence."""
from pathlib import Path
import re
import struct
import subprocess
import tempfile

from compare import Ghost, HERE, QUIET

ASM = """.intel_syntax noprefix
.text
.globl _choose
_choose:
 dec edi
 cmp edi,2
 ja Ldefault
Lbase:
 lea rax,[rip+Ltable]
 movsxd rcx,dword ptr [rax+rdi*4]
 add rcx,rax
 jmp rcx
Lfirst:
 jnc Ldefault
 mov eax,21
 ret
Lsecond:
 mov eax,42
 ret
Ldefault:
 mov eax,99
 ret
.p2align 2
Ltable:
 .long Lfirst-Ltable, Lsecond-Ltable, Lfirst-Ltable
"""

MAIN = """
#include <dlfcn.h>
#include <stdint.h>
extern uint64_t choose(uint64_t);
int main(void) {
    uint64_t (*replay)(uint64_t) = dlsym(RTLD_DEFAULT, "recovered");
    if (!replay) return 2;
    for (unsigned i = 0; i < 5; ++i)
        if (choose(i) != replay(i)) return 1;
    return 0;
}
"""


def test_switch_replay():
    with tempfile.TemporaryDirectory() as folder:
        p = Path(folder)
        asm, main, exe, spawn, library = (p / n for n in ("switch.s", "main.c", "program", "spawn", "test.dylib"))
        main.write_text(MAIN)
        subprocess.run(["clang", HERE / "spawn.c", "-o", spawn], check=True)

        def build(source, writable=False):
            asm.write_text(source)
            subprocess.run(["clang", "-arch", "x86_64", asm, main, "-o", exe], check=True)
            if writable:
                raw = bytearray(exe.read_bytes())
                pos = 32
                for _ in range(struct.unpack_from("<I", raw, 16)[0]):
                    kind, length = struct.unpack_from("<II", raw, pos)
                    if kind == 0x19 and raw[pos+8:pos+15] == b"__TEXT\0":
                        raw[pos+60] |= 2
                        break
                    pos += length
                else:
                    raise AssertionError("missing code segment")
                exe.write_bytes(raw)
            g = Ghost(exe, "x86_64", p)
            a, = [a for a, f in g.functions.items() if f["name"] == "_choose"]
            return g, a

        def run(body):
            subprocess.run(["clang", "-arch", "x86_64", "-O1", *QUIET, "-I", HERE, "-dynamiclib",
                            "-x", "c", "-", "-o", library], input=body, text=True, check=True)
            return subprocess.run([spawn, library, "", "", exe]).returncode

        g, a = build(ASM)
        line, = [l for l in g.lines(a) if l.get("checkedDispatch")]
        assert line["ir"] == "leave.jump" and line["confidence"] == "unverified"
        assert "__jump();" in line["text"] and "__jump();" in Ghost.statement(dict(line, checkedDispatch=False))
        assert not g.unknown(a), g.unknown(a)
        body, = g.sources(a)
        labels = re.findall(r"case \d+ull: goto (block_\d+);", body)
        assert len(set(labels)) == 2  # two cases share a destination
        assert run(body) == 0
        # Mutation control: a wrong case must differ from the original.
        assert run(body.replace(f"goto {labels[0]};", f"goto {labels[1]};", 1)) == 1
        g, a = build(ASM, writable=True)
        assert "__jump" in g.unknown(a)
        for damaged in (
            ASM.replace("Lsecond-Ltable", "0x7fffffff"),
            ASM.replace("Lsecond-Ltable", "Lbase-Ltable"),
            ASM.replace("ja Ldefault", "jl Ldefault"),
            ASM.replace("dec edi", "dec rdi"),
            ASM.replace("dec edi", "je Lbase\n dec edi"),
            ASM.replace("jmp rcx", "jmp rax"),
        ):
            g, a = build(damaged)
            assert "__jump" in g.unknown(a) and not any(l.get("checkedDispatch") for l in g.lines(a)), damaged


if __name__ == "__main__":
    test_switch_replay()
