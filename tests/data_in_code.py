"""Jump tables that the linker records as data must not decode as instructions."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
# The table's last bytes and the next function's first byte form one x86
# instruction (ff 55 48: call [rbp+0x48]), so linear decoding loses _after.
TABLE = " .long 0xffffffb4\n .long 0xffffffc9\n"
CASES = {
    "x86_64": (" movl $1,%eax\n retq\n", " pushq %rbp\n movq %rsp,%rbp\n movl $7,%eax\n popq %rbp\n retq\n", ""),
    "x86_64 zero fill": (" movl $1,%eax\n retq\n", " pushq %rbp\n movq %rsp,%rbp\n movl $7,%eax\n popq %rbp\n retq\n",
                         " .byte 0,0,0\n"),
    "arm64": (" mov w0,#1\n ret\n", " mov w0,#7\n ret\n", ""),
}

with tempfile.TemporaryDirectory(prefix="ghost-data-in-code-") as folder:
    tmp = Path(folder)
    for case, (before, after, fill) in CASES.items():
        arch = case.split()[0]
        for marked in (True, False):
            region = (" .data_region jt32\n" + TABLE + " .end_data_region\n") if marked else TABLE
            asm, lib = tmp / "in.s", tmp / f"{arch}{marked}.dylib"
            align = ".p2align 2\n" if arch == "arm64" else ""
            asm.write_text(f".text\n{align}.globl _before\n_before:\n{before}{region}{fill}.globl _after\n_after:\n{after}")
            subprocess.run(["clang", "-arch", arch, "-dynamiclib", asm, "-o", lib], check=True, timeout=60)
            report = json.loads(subprocess.run([CLI, lib], check=True, capture_output=True, timeout=60).stdout)
            symbols = subprocess.run(["nm", lib], check=True, capture_output=True, text=True).stdout
            start = {l.split()[2]: int(l.split()[0], 16) for l in symbols.splitlines() if " T " in l}
            rows = {int(i["address"], 16): i for i in report["instructions"]}
            found = {f["name"]: f for f in report["functions"]}
            table = start["_after"] - 8 - (3 if fill else 0)
            spans = sorted((a, i["size"]) for a, i in rows.items())
            assert all(a + n <= b for (a, n), (b, _) in zip(spans, spans[1:])), case
            if marked:
                assert [(rows[table + k]["mnemonic"], rows[table + k]["size"]) for k in (0, 4)] == [(".unknown", 4)] * 2, case
                assert rows[table]["bytes"] == "b4ffffff" and rows[table + 4]["bytes"] == "c9ffffff", case
                assert int(found["_after"]["address"], 16) == start["_after"], case
                assert found["_after"]["semantic"]["status"] == "modeled" or arch == "x86_64", case
            elif case == "x86_64":
                # Without the record, decoding still restarts at the listed start.
                assert int(found["_after"]["address"], 16) == start["_after"], case
                assert rows[start["_after"]]["mnemonic"] == "push" and not report["crossedStarts"], case
            # Either way no function runs into the next recorded one.
            assert int(found["_before"]["end"], 16) <= start["_after"], (case, marked, found["_before"]["end"])
print("recorded data ranges verified:", ", ".join(CASES))
