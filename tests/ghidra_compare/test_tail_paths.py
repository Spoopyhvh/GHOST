"""A direct branch may bypass the entire frame, including ambiguous stores."""
import json
from pathlib import Path
import subprocess
import tempfile

from compare import CLI


def test_paths(arch):
    arm = arch == "arm64"
    if arm:
        check, assign, jump = "cbz x0,1f", "mov x1,#0", "b _target"
        save, load = "stp x29,x30,[sp,#-16]!", "ldp x29,x30,[sp],#16"
        damage, bad = "mov x30,x1", "sub sp,sp,#16"
    else:
        check, assign, jump = "test rdi,rdi\n jz 1f", "xor esi,esi", "jmp _target"
        save, load = "push rbp\n mov rbp,rsp", "pop rbp"
        damage, bad = "mov rbx,rsi", "mov [rsp],rsi"
    cases = {
        "bypass": [check, save, load, "ret", "1:", assign, jump],
        "damaged": [check, "ret", "1:", damage, jump],
        "bad": [check, "ret", "1:", bad, jump],
        "join": [check, damage, "1:", assign, jump],
        "target": ["ret"],
    }
    if not arm:
        store = "mov [rsp+rdi*8],rsi"
        cases["disjoint"] = [save, check, store, load, "ret", "1:", load, jump]
        cases["overlap"] = [save, check, store, "1:", load, jump]
    source = ".text\n" if arm else ".intel_syntax noprefix\n"
    for name, body in cases.items():
        source += f".globl _{name}\n_{name}:\n" + "\n".join(body) + "\n"
    with tempfile.TemporaryDirectory() as tmp:
        lib = Path(tmp) / "tails.dylib"
        subprocess.run(["clang", "-arch", arch, "-dynamiclib", "-x", "assembler", "-", "-o", lib],
                       input=source, text=True, check=True)
        result = json.loads(subprocess.check_output([CLI, lib, "--best-effort"]))
    by_name = {r["name"].lstrip("_"): r for r in result["functions"]}
    for name in cases.keys() - {"target"}:
        lines = by_name[name]["semantic"]["bestEffort"]["lines"]
        tails = [l for l in lines if l.get("call", {}).get("tail")]
        if name in ("bypass", "disjoint"):
            assert len(tails) == 1 and tails[0]["confidence"] == "unverified", (arch, name, lines)
            assert tails[0]["call"]["target"] == by_name["target"]["address"]
        else:
            assert not tails and any("__jump();" in l["text"] for l in lines), (arch, name, lines)


if __name__ == "__main__":
    for arch in ("arm64", "x86_64"):
        test_paths(arch)
    print("PASS tail paths require preserved registers and unaffected return slots")
