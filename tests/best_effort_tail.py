"""Only infer tail transfers from linked, frame-balanced register wrappers."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

CLI = os.environ.get("GHOST_TEST_CLI", Path(__file__).resolve().parents[1] / "dist/GhostCLI")
with tempfile.TemporaryDirectory() as directory:
    root = Path(directory)
    for arch in ("arm64", "x86_64"):
        arm = arch == "arm64"
        body = "mov w2,w2" if arm else "push rbp\n mov rbp,rsp\n mov edx,edx\n pop rbp"
        jump = "b" if arm else "jmp"
        damage = "mov x30,x0" if arm else "push rbp"
        indirect = "br x1" if arm else "jmp rsi"
        product = "mul w0,w2,w1" if arm else "mov edi,esi\n imul edi,edx"
        asm = root / "test.s"
        asm.write_text((".p2align 2\n" if arm else ".intel_syntax noprefix\n") + f"""
.globl _wrap, _broken, _indirect, _target
.globl _allocate, _terminate, _bad_import, _unsafe_product
_allocate:
 {product}
 {jump} _malloc
_terminate:
 {jump} _abort
_unsafe_product:
 {"mul x19,x1,x2" if arm else "imul rsi"}
 {jump} _malloc
_bad_import:
 {damage}
 {jump} _free
_wrap:
 {body}
 {jump} _target
 .p2align 4
_broken:
 {damage}
 {jump} _target
_indirect:
 {indirect}
_target:
 ret
""")
        lib = root / "test.dylib"
        subprocess.run(["clang", "-arch", arch, "-dynamiclib", asm, "-o", lib], check=True)
        report = json.loads(subprocess.check_output([CLI, lib, "auto", "0", "65536", "--best-effort"]))
        functions = {f["name"].lstrip("_"): f for f in report["functions"]}
        def lines(name):
            return functions[name]["semantic"]["bestEffort"]["lines"]
        tail = next(l for l in lines("wrap") if l["ir"] == "unknown.call")
        assert tail["text"].startswith("return __call("), tail
        assert tail["confidence"] == "unverified" and tail["call"]["tail"]
        assert tail["call"]["target"] == functions["target"]["address"]
        assert tail["call"]["stackArgumentsMayBeMissing"]
        assert len(tail["call"]["arguments"]) == (8 if arm else 6)
        for name, symbol in (("allocate", "_malloc"), ("terminate", "_abort")):
            row = next(l for l in lines(name) if l["ir"] == "unknown.call")
            assert row["call"]["tail"] and row["call"]["import"] == symbol, row
            assert row["confidence"] == "unverified"
            assert row["text"].startswith("return ") == (name == "allocate")
            assert row["call"]["returns"].startswith("never") == (name == "terminate")
        for name in ("broken", "indirect", "bad_import", "unsafe_product"):
            assert any("__jump();" in l["text"] for l in lines(name)), lines(name)
        print(arch, "PASS")
