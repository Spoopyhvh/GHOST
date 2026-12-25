"""Two paths can pass different arguments through the same Apple ARM64 stack slot."""
import json
import os
from pathlib import Path
import subprocess
import tempfile


def test_stack_join():
    cases = {"both": "str x3,[sp]", "gap": "nop", "narrow": "str w3,[sp]",
             "overwritten": "str x3,[sp]\n str w2,[sp,#4]", "other": "str x3,[sp,#8]",
             "ignored": "str x3,[sp]"}
    with tempfile.TemporaryDirectory() as folder:
        src, lib = Path(folder) / "join.s", Path(folder) / "join.dylib"
        src.write_text(".text\n.p2align 2\n_read: ldr x0,[sp]\n ret\n_ignore: mov x0,#0\n ret\n" +
                       "".join(f"""
.globl _{name}
_{name}:
 sub sp,sp,#32
 stp x29,x30,[sp,#16]
 cbz x0,1f
 str x2,[sp]
 b 2f
1:
 {store}
2:
 bl {'_ignore' if name == 'ignored' else '_read'}
 ldp x29,x30,[sp,#16]
 add sp,sp,#32
 ret
""" for name, store in cases.items()))
        subprocess.run(["clang", "-arch", "arm64", "-dynamiclib", src, "-o", lib], check=True)
        cli = os.environ.get("GHOST_TEST_CLI", "dist/GhostCLI")
        report = json.loads(subprocess.check_output([cli, lib, "--best-effort"]))
        for name in cases:
            f, = [f for f in report["functions"] if f["name"] == "_" + name]
            line, = [l for l in f["semantic"]["bestEffort"]["lines"] if "call" in l]
            slots = line["call"]["stackArguments"]
            if name != "both":
                assert not slots, (name, slots)
                continue
            assert len(slots) == 1 and "*(uint64_t *)(sp)" in line["text"], line
            slot = slots[0]
            assert slot["evidence"] == "possible" and line["confidence"] == "unverified"
            assert slot["storedOnPaths"] == [hex(int(f["address"], 16) + n) for n in (12, 20)]


if __name__ == "__main__":
    test_stack_join()
    print("PASS different full-width stores reaching one stack argument and five rejection cases")
