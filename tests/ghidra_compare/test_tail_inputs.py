"""ARM64 tail helpers can forward live values from the caller's saved registers."""
from pathlib import Path
import subprocess
import tempfile

from compare import ENTRY, Ghost, HERE, QUIET


def test_tail_inputs():
    ghost = Ghost.__new__(Ghost)
    ghost.arch = "arm64"
    ghost.functions = {0: {"semantic": {}}}
    lines = [{"ir": "variable", "text": f"uint64_t {r} = in_{r};"}
             for r in ("x0", "x1", "x2", "x19", "x23", "x28")]
    lines.extend([{"ir": "add", "text": "x2 = x19 + x23 + x28;"},
                  {"ir": "unknown.call", "call": {"tail": True},
                   "text": "return __call(x0, x1, x2); /* b #0x1234; */"}])
    ghost.lines = lambda _: lines
    source = ghost.sources(0)[0]
    assert "0xbad0" not in source
    # Ordinary bodies still use the old adapter. Never rebase caller stack
    # references onto a wrapper that pushed register arguments.
    lines.insert(0, {"ir": "variable", "text": "uint64_t sp = in_sp;"})
    assert "0xbad0" in ghost.sources(0)[0]
    bridge = """
.globl _test_call
.p2align 2
_test_call:
 stp x19, x30, [sp, #-32]!
 stp x23, x28, [sp, #16]
 mov x19, #3
 mov x23, #7
 mov x28, #13
 bl _recovered_entry
 ldp x23, x28, [sp, #16]
 ldp x19, x30, [sp], #32
 ret
"""
    source = """
#include <stdint.h>
uint64_t sum(uint64_t x, uint64_t y, uint64_t z) { return x + y + z; }
extern uint64_t test_call(uint64_t, uint64_t);
int main(void) { return test_call(17, 11) != 51; }
""" + source.replace("0x1234ull", "sum")
    with tempfile.TemporaryDirectory() as folder:
        p = Path(folder)
        (p / "entry.s").write_text(bridge + ENTRY["arm64"])
        for body, expected in ((source, 0), (source.replace("+ x28;", "+ x28 + 1;"), 1)):
            (p / "test.c").write_text(body)
            subprocess.run(["clang", "-arch", "arm64", "-O1", *QUIET, "-I", HERE, p / "test.c",
                            p / "entry.s", "-o", p / "test"], check=True)
            assert subprocess.run([p / "test"]).returncode == expected


if __name__ == "__main__":
    test_tail_inputs()
