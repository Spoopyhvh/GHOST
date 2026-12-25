"""Every unverified best-effort line says why, and no other line does."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
# function: assembly, then instruction number, text and the reason of a line.
ARM = {
    "call": ("bl _ext\n add x0,x0,#1\n ret", [
        (0, "x0 = __call(", "GHOST does not know what the called function does or returns."),
        (1, "x0 = x0 + 1", "Depends on x0, which the call at {0} may change.")]),
    "chain": ("fcvtzs x1,d0\n add x2,x1,#1\n mov x3,x2\n mov x0,x3\n ret", [
        (0, "x1 = __fcvtzs", "GHOST does not model this instruction, so its result is unknown."),
        (1, "x2 = ", "Depends on x1, which is unknown after {0}."),
        (3, "x0 = x3", "Depends on x1, which is unknown after {0}."),
        (4, "return x0", "Depends on x1, which is unknown after {0}.")]),
    "sign": ("pacibsp\n mov x0,#1\n retab", [
        (0, "__pacibsp", "GHOST does not verify pointer signing, so the result is unknown.")]),
    "jump": ("br x3\n mov x0,#1\n ret", [
        (0, "__jump", "The target of this jump is not resolved.")]),
    "skipped": ("fmov d0,x0\n b 1f\n mov x0,#1\n1: ret", [
        (2, "mov x0", "No known path through this function reaches this code.")]),
    "bytes": (".long 0xffffffff\n ret", [
        (0, "__undecoded", "These bytes do not decode as an instruction. The rest of this path is unknown.")]),
    "trap": ("fmov d0,x0\n brk #1", [
        (1, "__trap", "Execution stops here. What the system does next is unknown.")]),
}
X86 = {
    "flags": ("ucomisd %xmm1,%xmm0\n jne 1f\n movl $1,%eax\n retq\n1: movl $2,%eax\n retq", [
        (1, "if (", "Depends on|GHOST does not model this condition exactly.")]),
    "call": ("callq _ext\n addq $1,%rax\n retq", [
        (1, "rax = rax + 1", "Depends on rax, which the call at {0} may change.")]),
}
total = 0
with tempfile.TemporaryDirectory(prefix="ghost-reasons-") as folder:
    tmp = Path(folder)
    for arch, table in (("arm64e", ARM), ("x86_64", X86)):
        (tmp / "in.s").write_text(".p2align 2\n" + "".join(f".globl _{n}\n_{n}: {b}\n" for n, (b, _) in table.items()))
        subprocess.run(["clang", "-arch", arch, "-c", tmp / "in.s", "-o", tmp / "in.o"], check=True, timeout=60)
        r = json.loads(subprocess.run([CLI, tmp / "in.o", "--best-effort"], check=True, capture_output=True, timeout=60).stdout)
        for f in r["functions"]:
            rows = f["semantic"]["bestEffort"]["lines"]
            for line in rows:
                assert ("why" in line) == (line["confidence"] == "unverified"), line
                assert "could not verify" not in line.get("why", ""), line
                total += "why" in line
            code = [i["address"] for i in r["instructions"] if int(f["address"], 16) <= int(i["address"], 16) < int(f["end"], 16)]
            for at, text, why in table[f["name"][1:]][1]:
                found = [l["why"] for l in rows if l["address"] == code[at] and text in l["text"] and "why" in l]
                allowed = why.format(*code).split("|")
                assert found and any(w.startswith(a) for w in found for a in allowed), (f["name"], text, found, rows)
print(f"PASS reasons: {total} unverified lines explain themselves")
