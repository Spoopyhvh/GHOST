"""Check bounded x86 resynchronization against independent symbols in linked Mach-O code."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = Path(os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")).resolve()


def run(*args):
    return subprocess.check_output(args, timeout=30)


def inspect(tmp, name, prefix, gap):
    src = tmp / (name + ".s")
    image = tmp / name
    src.write_text(f"""
.text
.globl _main
_main:
    xor %eax, %eax
    {prefix}
    .byte {gap}
.globl _padded_leaf
_padded_leaf:
    movl $0x12345678, %eax
    ret
""")
    run("clang", "-arch", "x86_64", src, "-o", image)
    table = run("/usr/bin/nm", "-nm", image).decode()
    match = re.search(r"^([0-9a-f]+) \(__TEXT,__text\) external _padded_leaf$", table, re.M)
    assert match, table
    start = int(match[1], 16)
    report = json.loads(run(CLI, image))
    return start, report


def main():
    with tempfile.TemporaryDirectory(prefix="ghost-padding-") as temp:
        tmp = Path(temp)
        for name, prefix, gap, expected in [
            ("after_ret", "ret", "0,0,0", True),
            ("after_fallthrough", "nop", "0,0,0", False),
            ("live_prefix", "ret", "0x41", False),
        ]:
            start, report = inspect(tmp, name, prefix, gap)
            insns = report["instructions"]
            at = next((i for i in insns if int(i["address"], 16) == start), None)
            fn = next((f for f in report["functions"] if int(f["address"], 16) == start), None)
            if expected:
                assert fn and fn["name"] == "_padded_leaf", (name, fn)
                assert at and at["bytes"] == "b878563412" and at["mnemonic"] == "mov", (name, at)
                assert fn["semantic"]["status"] == "modeled", (name, fn["semantic"]["diagnostics"])
                assert fn["semantic"]["lines"][-1]["text"] == "return 305419896;", fn["semantic"]["lines"]
            else:
                assert at is None, (name, at)
                assert any(int(i["address"],16) < start < int(i["address"],16)+i["size"]
                           for i in insns), (name, "overlapping decode was not exercised")
            spans = [(int(i["address"],16),i["size"]) for i in insns]
            assert all(a+n <= b for ((a,n),(b,_)) in zip(spans,spans[1:])), name
    print("PASS linked symbol after odd zero padding, fallthrough and nonzero-prefix refusals, disjoint linear instruction spans")


if __name__ == "__main__":
    main()
