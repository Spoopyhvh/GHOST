"""Infer local tail calls only when the whole frame is restored on all paths."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

CLI = os.environ.get("GHOST_TEST_CLI", Path(__file__).resolve().parents[1] / "dist/GhostCLI")


def check(arch, root):
    arm = arch == "arm64"
    head, save, call, restore, jump, test, damage, slot, push = (
        (".p2align 2", "stp x29,x30,[sp,#-16]!", "bl _helper", "ldp x29,x30,[sp],#16",
         "b _callee", "cbz x0,1f", "mov x19,x0", "str x0,[sp,#8]", "sub sp,sp,#16")
        if arm else
        (".intel_syntax noprefix", "push rbp\nmov rbp,rsp", "call _helper", "pop rbp",
         "jmp _callee", "test edi,edi\njz 1f", "mov rbx,rdi", "mov [rsp],rdi", "push rax")
    )
    cases = {
        "good": [save, call, restore, jump],
        "diamond": [save, test, call, "1:", restore, jump],
        "flat": [save, test, "b 2f" if arm else "jmp 2f", "1:", call, test.replace("1f", "3f"),
                 "2:", restore, "ret", "3:", restore, jump, "nop"],
        "imported": [save, call, restore, "b _free" if arm else "jmp _free"],
        "damaged": [save, call, damage, restore, jump],
        "overwritten": [save, slot, restore, jump],
        "unbalanced": [save, call, jump],
        "mixed": [save, test, push, "1:", restore, jump],
        "clobber": [save, test, damage, "1:", restore, jump],
        "return_slot": [save, "str x0,[sp,#8]" if arm else "mov [rsp+8],rdi", restore, jump],
        "helper": ["ret"],
        "callee": ["ret"],
    }
    if arm:
        cases["leaf"] = [test, "ldr x0,[x0]", jump, "1:", "ret"]
        cases["lost_link"] = ["mov x30,x0", jump]
    asm = root / "tail.s"
    asm.write_text(head + "\n" + "".join(f".globl _{k}\n_{k}:\n" + "\n".join(v) + "\n" for k, v in cases.items()))
    lib = root / "tail.dylib"
    subprocess.run(["clang", "-arch", arch, "-dynamiclib", asm, "-o", lib], check=True)
    data = json.loads(subprocess.check_output([CLI, lib, "auto", "0", "65536", "--best-effort"]))
    functions = {f["name"].lstrip("_"): f for f in data["functions"]}
    for name in cases.keys() - {"callee", "helper"}:
        lines = functions[name]["semantic"]["bestEffort"]["lines"]
        tails = [l for l in lines if l.get("call", {}).get("tail")]
        if name in ("good", "diamond", "flat", "imported", "leaf"):
            assert len(tails) == 1, (arch, name, [l["text"] for l in lines])
            tail = tails[0]
            assert tail["confidence"] == "unverified" and tail["text"].strip().startswith("return __call(")
            if name == "imported":
                assert tail["call"]["import"] == "_free"
            else:
                assert tail["call"]["target"] == functions["callee"]["address"]
            assert not any(l["ir"] == "jump" and l["address"] == tail["address"] for l in lines)
        else:
            assert not tails and any("__jump();" in l["text"] for l in lines), (arch, name, tails)
    print(arch, "PASS restored frame tail calls")


with tempfile.TemporaryDirectory() as folder:
    for arch in ("arm64", "x86_64"):
        check(arch, Path(folder))
