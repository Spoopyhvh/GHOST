"""Positive and negative evidence at direct call boundaries on both Darwin ABIs."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

CLI = os.environ.get("GHOST_TEST_CLI", "dist/GhostCLI")


def build(folder, arm):
    arch = "arm64" if arm else "x86_64"
    if arm:
        pre, post = "stp x29, x30, [sp, #-32]!", "ldp x29, x30, [sp], #32"
        cases = {
            "overwritten": "cbz x0, 1f\n mov w2,#7\n b 2f\n1: mov x2,#1\n2: mov x0,x2",
            "local": "sub sp,sp,#48\n add x8,sp,#16\n ldr x0,[x8,x0,lsl #3]\n add sp,sp,#48",
            "saved": "stp x29,x30,[sp,#-16]!\n ldr x0,[sp,#8]\n ldp x29,x30,[sp],#16",
            "unrelated": "mov x0,#1",
            "barrier": "cbz x0,1f\n bl _unrelated\n mov x0,x2\n1: nop",
            "unknown": "cbz x0,1f\n svc #0\n mov x0,x2\n1: nop",
            "extract": "cbz x0,1f\n sbfx x2,x0,#0,#1\n mov x0,x2\n1: nop",
            "extend": "cbz x0,1f\n sxtw x2,w0\n mov x0,x2\n1: nop",
            "extend_source": "cbz x0,1f\n sxtw x2,w2\n mov x0,x2\n1: nop",
            "extract_source": "cbz x0,1f\n sbfx x2,x2,#0,#1\n mov x0,x2\n1: nop",
            "branch": "cbz x0,1f\n mov x0,x2\n1: nop",
            "join": "cbz x0,1f\n mov x2,#3\n1: mov x0,x2",
            "indexed": "sub sp,sp,#32\n add x8,sp,#32\n ldr x0,[x8,x0,lsl #3]\n add sp,sp,#32",
        }
        store = "str x9,[sp,#16]"
    else:
        pre, post = "sub rsp,40", "add rsp,40"
        cases = {
            "overwritten": "test edi,edi\n je 1f\n xor edx,edx\n jmp 2f\n1: mov edx,1\n2: mov rax,rdx",
            "local": "push rbp\n mov rbp,rsp\n lea rax,[rbp-32]\n mov rax,[rax+rdi*8]\n pop rbp",
            "saved": "push rbp\n mov rbp,rsp\n mov rax,[rbp]\n add rax,[rbp+8]\n pop rbp",
            "unrelated": "mov eax,1",
            "barrier": "test edi,edi\n je 1f\n call _unrelated\n mov rax,rdx\n1: nop",
            "unknown": "test edi,edi\n je 1f\n syscall\n mov rax,rdx\n1: nop",
            "branch": "test edi,edi\n je 1f\n mov rax,rdx\n1: nop",
            "join": "test edi,edi\n je 1f\n mov edx,3\n1: mov rax,rdx",
            "indexed": "push rbp\n mov rbp,rsp\n mov rax,[rbp+rdi*8+16]\n pop rbp",
            "address": "lea rax,[rsp+8]\n mov rax,[rax+rdi*8]",
            "gap": "mov rax,[rsp+rdi*8+8]",
            "short": "mov rax,[rsp+rdi*8+48]",
            "unrelated_copy": "mov eax,1",
            "too_late": ".rept 64\n nop\n .endr\n mov rax,rdx",
        }
        store = "mov qword ptr [rsp+16],17"
    source = "" if arm else ".intel_syntax noprefix\n"
    for name, code in cases.items():
        source += f".globl _{name}, _caller_{name}\n_{name}: {code}\n ret\n_caller_{name}: {pre}\n"
        if name in ("unrelated", "gap"):
            source += store + "\n"
        if name in ("unrelated_copy", "short"):
            source += (" sub rsp,64\n movups xmm0,[rsp+32]\n movups xmm1,[rsp+48]\n"
                       " movups [rsp],xmm0\n movups [rsp+16],xmm1\n")
        source += f" {'bl' if arm else 'call'} _{name}\n"
        if name in ("unrelated_copy", "short"):
            source += " add rsp,64\n"
        source += f" {post}\n ret\n"
    asm, main, exe = folder / "cases.s", folder / "main.c", folder / arch
    asm.write_text(source)
    main.write_text("int main(void) {return 0;}\n")
    subprocess.run(["clang", "-arch", arch, asm, main, "-o", exe], check=True)
    report = json.loads(subprocess.check_output([CLI, exe, "--best-effort"]))
    return {f["name"].split("caller_")[1]: next(l for l in f["semantic"]["bestEffort"]["lines"] if "call" in l)
            for f in report["functions"] if "caller_" in f["name"]}


def check(rows, arm):
    third = "x2" if arm else "rdx"
    negative = ["overwritten", "local", "saved", "unrelated", "barrier", "unknown"]
    if arm:
        negative.extend(("extract", "extend"))
    else:
        negative.extend(("unrelated_copy", "too_late"))
    for name in negative:
        call = rows[name]["call"]
        assert not any(a["register"] == third for a in call["arguments"]), (name, call)
        assert not call["stackArguments"] and not call.get("missingStackArguments"), (name, call)
    positive = ["branch", "join"]
    if arm:
        positive.extend(("extract_source", "extend_source"))
    for name in positive:
        args = rows[name]["call"]["arguments"]
        assert any(a["register"] == third and a["evidence"] == "possible"
                   and "called function reads it" in a["reason"] for a in args), (name, args)
    for name in (("indexed",) if arm else ("indexed", "address", "gap", "short")):
        row = rows[name]
        call = row["call"]
        assert not call["stackArguments"] and call["stackArgumentsMayBeMissing"], row
        assert call["missingStackArguments"] and "stack arguments are missing" in row["text"], row
        assert row["confidence"] == "unverified"


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        for arm in (False, True):
            check(build(Path(tmp), arm), arm)
    print("PASS path-sensitive direct inputs and stack evidence controls")
