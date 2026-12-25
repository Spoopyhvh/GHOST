"""The caller must observe a wrong secondary result even when x0 is correct."""
from pathlib import Path
import subprocess
import tempfile

from compare import ENTRY, Ghost, HERE, QUIET


def test_leaf_state():
    ghost = Ghost.__new__(Ghost)
    ghost.arch = "arm64"
    ghost.functions = {0: {"end": "0x8", "semantic": {"status": "partial"}}}
    add = {"address": "0x0", "flow": "next", "mnemonic": "add",
           "reads": ["x22", "x8"], "writes": ["x9"]}
    ret = {"address": "0x4", "flow": "return", "mnemonic": "ret", "operands": "", "writes": []}
    ghost.report = {"instructions": [add, ret]}
    lines = [{"ir": "variable", "text": f"uint64_t {r} = in_{r};"} for r in ("x0", "x22", "x8")]
    lines += [{"ir": "variable", "text": "uint64_t x9;"},
              {"ir": "add.u64", "address": "0x0", "text": "x9 = x22 + x8;"},
              {"ir": "return.u64", "address": "0x4", "text": "return x0;"}]
    ghost.lines = lambda _: lines
    good = ghost.sources(0)[0]
    assert "0xbad0" not in good
    for field, value in (("writes", ["x9", "nzcv"]), ("writes", ["x10"]), ("flow", "call"),
                         ("reads", ["sp", "x8"]), ("reads", ["x17", "x8"])):
        original = add[field]
        add[field] = value
        assert "0xbad0" in ghost.sources(0)[0]
        add[field] = original
    lines[-2]["text"] = "x9 = x22 - x8;"
    wrong = ghost.sources(0)[0]
    assert "0xbad0" not in wrong
    bridge = """
.globl _observe
.p2align 2
_observe:
 stp x22, x30, [sp, #-16]!
 mov x22, #39
 mov x8, #3
 bl _recovered_entry
 cmp x0, #7
 csel x0, x9, xzr, eq
 ldp x22, x30, [sp], #16
 ret
"""
    driver = """
extern uint64_t observe(uint64_t);
int main(void) { return observe(7) != 42; }
"""
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        (root / "entry.s").write_text(bridge + ENTRY["arm64"])
        for body, expected in ((good, 0), (wrong, 1)):
            (root / "test.c").write_text(body + driver)
            subprocess.run(["clang", "-arch", "arm64", "-O1", *QUIET, "-I", HERE,
                            root / "test.c", root / "entry.s", "-o", root / "test"], check=True)
            assert subprocess.run([root / "test"]).returncode == expected


if __name__ == "__main__":
    test_leaf_state()
