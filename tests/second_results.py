"""Omitted last writes at returns and direct consumption on both ABIs."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

CLI = os.environ.get("GHOST_TEST_CLI", Path(__file__).resolve().parents[1] / "dist/GhostCLI")


def check(tmp, arch):
    arm = arch == "arm64"
    reg = "x1" if arm else "rdx"
    mov = "mov x1, x2" if arm else "mov %rsi,%rdx"
    narrow = "mov w1,w2" if arm else "mov %esi,%edx"
    use = "add x0,x1,x2" if arm else "lea (%rdx,%rsi),%rax"
    base = "mov x0,x2" if arm else "mov %rsi,%rax"
    cond = "cbz x0," if arm else "test %edi,%edi\n je "
    jump = "b " if arm else "jmp "
    call = "bl " if arm else "call "
    other = "mov x10,x2" if arm else "mov %rsi,%r10"
    read = "add x0,x0,x10" if arm else "add %r10,%rax"
    clear = "mov x1,xzr" if arm else "xor %edx,%edx"
    cases = {
        "main": base,
        "unseen": f"{base}\n {mov}",
        "low": f"{base}\n {narrow}",
        "scratch": f"{mov}\n {use}",
        "overwritten": f"{narrow}\n {mov}\n {use}",
        "unreachable": f"{base}\n ret\n {mov}",
        "split": f"{base}\n {cond}Lother\n {mov}\n ret\nLother:\n {base}",
        "join": f"{base}\n {cond}Ljoin\n {mov}\nLjoin:",
        "loop": f"{base}\n {mov}\nLtest:\n {cond}Lend\n {jump}Ltest\nLend:",
        "pair": f"{base}\n {mov}",
        "reader": f"{call}_pair\n {use}",
        "killed": f"{base}\n {mov}",
        "kill": f"{call}_killed\n {clear}\n {use}",
        "extra": f"{base}\n {other}",
        "consume": f"{call}_extra\n {read}",
        "barrier": f"{base}\n {other}",
        "unknown": f"{call}_barrier\n " + ("blr x3" if arm else "call *%rdi") + f"\n {read}",
    }
    if not arm:
        # Preserving bits of an old value is not evidence of a fresh use.
        cases.update(byte=f"{base}\n {mov}", replace="call _byte\n mov %sil,%dl\n movzbl %dl,%eax",
                     flags=f"{base}\n cmp %esi,%edi", check="call _flags\n sete %al")
    asm = "".join(f".globl _{name}\n_{name}:\n {body}\n ret\n" for name, body in cases.items())
    source, program = tmp / "cases.s", tmp / arch
    source.write_text(".p2align 2\n" + asm)
    subprocess.run(["clang", "-arch", arch, source, "-o", program], check=True)
    for options in ([], ["--best-effort"]):
        report = json.loads(subprocess.check_output([CLI, program, *options]))
        def semantic(name):
            return next(f["semantic"] for f in report["functions"] if f["name"] == "_" + name)
        for name in ("scratch", "overwritten", "unreachable", "barrier"):
            s = semantic(name)
            assert s["status"] == "modeled", (arch, name, s["diagnostics"])
        for name in ("unseen", "low", "split", "join", "loop", "pair", "killed", "extra"):
            s = semantic(name)
            assert s["status"] == "partial" and not s["lines"] and not s["normalizedDigest"], (arch, name, s["status"])
            issue, = s["diagnostics"]
            output = ("x10" if arm else "r10") if name == "extra" else reg
            assert output in issue["reason"] and ("direct call" in issue["reason"]) == (name in ("pair", "extra")), issue
            if options:
                lines = s["bestEffort"]["lines"]
                assert any(l["text"].strip().startswith(output + " = ") and l["address"] == issue["address"]
                           for l in lines), (name, lines)
                if name != "extra":
                    marked = [l for l in lines if "possible second result in " + reg in l["text"]]
                    assert len(marked) == 1 and marked[0]["confidence"] != "modeled", (name, lines)
        if not arm:
            diagnostic, = semantic("byte")["diagnostics"]
            assert "direct call" not in diagnostic["reason"], diagnostic
            diagnostic, = semantic("flags")["diagnostics"]
            assert "condition flags" in diagnostic["reason"], diagnostic
        if options:
            call_line, = [l for l in semantic("consume")["bestEffort"]["lines"] if "call" in l]
            assert ("x10" if arm else "r10") in call_line["call"]["extraState"]["outputs"]


with tempfile.TemporaryDirectory() as folder:
    for arch in ("arm64", "x86_64"):
        check(Path(folder), arch)
print("PASS last second-register writes, scratch uses, joins, loops and private caller outputs")
