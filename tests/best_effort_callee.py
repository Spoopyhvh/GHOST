"""Call arguments that the called function's own entry code shows, and Apple's stack probe."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
# reads: used at once. outer: two calls away. clears, saves: a register that is
# named without using its value. late: only read on one path. again: recursion.
ARM = """
.globl _reads,_f_reads,_f_outer,_clears,_f_clears,_late,_f_late,_again,_f_again,_f_set,_list,_f_list,_plain,_f_plain,_f_probe
.p2align 2
_reads: ldr w0,[x1]
 ret
_f_reads: stp x29,x30,[sp,#-16]!
 bl _reads
 ldp x29,x30,[sp],#16
 ret
_f_outer: stp x29,x30,[sp,#-16]!
 bl _f_reads
 ldp x29,x30,[sp],#16
 ret
_clears: eor x0,x0,x0
 mov x1,#1
 add x0,x0,x1
 ret
_f_clears: stp x29,x30,[sp,#-16]!
 bl _clears
 ldp x29,x30,[sp],#16
 ret
_late: cbz x0,1f
 mov x0,x1
1: ret
_f_late: stp x29,x30,[sp,#-16]!
 bl _late
 ldp x29,x30,[sp],#16
 ret
_again: stp x29,x30,[sp,#-16]!
 bl _f_again
 ldp x29,x30,[sp],#16
 ret
_f_again: stp x29,x30,[sp,#-16]!
 bl _again
 ldp x29,x30,[sp],#16
 ret
_f_set: stp x29,x30,[sp,#-16]!
 mov x1,#5
 bl _late
 ldp x29,x30,[sp],#16
 ret
_list: sub sp,sp,#32
 stp x29,x30,[sp,#16]
 add x29,sp,#16
 add x8,x29,#16
 str x8,[sp,#8]
 bl _ext
 ldp x29,x30,[sp,#16]
 add sp,sp,#32
 ret
_plain: sub sp,sp,#32
 stp x29,x30,[sp,#16]
 add x29,sp,#16
 add x8,sp,#8
 str x8,[sp]
 bl _ext
 ldp x29,x30,[sp,#16]
 add sp,sp,#32
 ret
""" + "".join(f"""_f_{name}: sub sp,sp,#64
 stp x29,x30,[sp,#48]
 add x29,sp,#48
 mov x8,sp
 str x8,[sp,#40]
 add x9,sp,#24
 str x9,[x8]
 str xzr,[x8,#8]
 bl _{name}
 ldr x8,[sp,#40]
 ldp x29,x30,[sp,#48]
 add sp,sp,#64
 ret
""" for name in ("list", "plain")) + """_f_probe: stp x29,x30,[sp,#-16]!
 mov x9,#8192
 mov x10,#7
 bl ____chkstk_darwin
 sub sp,sp,x9
 add x0,x1,x10
 mov x2,x16
 str x2,[x3]
 add sp,sp,#2,lsl #12
 ldp x29,x30,[sp],#16
 ret
"""
X86 = """
.intel_syntax noprefix
.globl _reads,_f_reads,_f_outer,_clears,_f_clears,_saves,_f_saves,_late,_f_late,_again,_f_again,_f_set,_list,_f_list,_plain,_f_plain,_f_probe
_reads: movsxd rax,dword ptr [rsi]
 ret
_f_reads: push rbp
 call _reads
 pop rbp
 ret
_f_outer: push rbp
 call _f_reads
 pop rbp
 ret
_clears: xor edi,edi
 mov esi,1
 lea rax,[rdi+rsi]
 ret
_f_clears: push rbp
 call _clears
 pop rbp
 ret
_saves: push rcx
 mov eax,1
 pop rcx
 ret
_f_saves: push rbp
 call _saves
 pop rbp
 ret
_late: test rdi,rdi
 je 1f
 mov rdi,rsi
1: mov rax,rdi
 ret
_f_late: push rbp
 call _late
 pop rbp
 ret
_again: push rbp
 call _f_again
 pop rbp
 ret
_f_again: push rbp
 call _again
 pop rbp
 ret
_f_set: push rbp
 mov esi,5
 call _late
 pop rbp
 ret
_list: push rbp
 mov rbp,rsp
 push rbx
 sub rsp,56
 test al,al
 je 1f
 movaps xmmword ptr [rbp-48],xmm0
1: lea rcx,[rbp+16]
 mov qword ptr [rbp-24],rcx
 call _ext
 add rsp,56
 pop rbx
 pop rbp
 ret
_plain: push rbp
 mov rbp,rsp
 sub rsp,48
 test al,al
 je 1f
 lea rcx,[rbp+16]
 mov qword ptr [rbp-24],rcx
1: lea rcx,[rbp-16]
 mov qword ptr [rbp-24],rcx
 call _ext
 add rsp,48
 pop rbp
 ret
""" + "".join(f"""_f_{name}: push rbp
 mov rbp,rsp
 sub rsp,48
 mov rax,rsp
 mov qword ptr [rbp-8],rax
 mov qword ptr [rax],0
 mov edi,1
 mov esi,2
 mov edx,3
 mov ecx,4
 mov r8d,5
 mov r9d,6
 call _{name}
 mov rax,qword ptr [rbp-8]
 add rsp,48
 pop rbp
 ret
""" for name in ("list", "plain")) + """_f_probe: push rbp
 mov rbp,rsp
 mov eax,8192
 mov r10d,7
 call ____chkstk_darwin
 sub rsp,rax
 lea rax,[rsi+r10]
 mov rsp,rbp
 pop rbp
 ret
"""
OTHER = "int _ext(void){return 0;}int ext(void){return 0;}int main(void){return 0;}\n"


def functions(tmp, arch, source):
    asm, other, program = tmp / f"{arch}.s", tmp / "other.c", tmp / arch
    asm.write_text(source)
    other.write_text(OTHER)
    subprocess.run(["clang", "-arch", arch, asm, other, "-o", program], check=True, capture_output=True)
    report = json.loads(subprocess.run([CLI, program, "--best-effort"], check=True, capture_output=True, timeout=60).stdout)
    return {f["name"].lstrip("_"): f["semantic"]["bestEffort"]["lines"] for f in report["functions"]
            if f["semantic"].get("bestEffort", {}).get("lines")}


def call(lines):
    found = [l for l in lines if "call" in l]
    assert len(found) == 1, lines
    assert found[0]["confidence"] == "unverified", found
    assert all(a["confidence"] == "inferred" and a["reason"] for a in found[0]["call"]["arguments"] + found[0]["call"]["stackArguments"])
    return found[0]


def evidence(lines):
    return {a["register"]: a["evidence"] for a in call(lines)["call"]["arguments"]}


with tempfile.TemporaryDirectory(prefix="ghost-best-effort-callee-") as folder:
    for arch, source in (("arm64", ARM), ("x86_64", X86)):
        arm = arch == "arm64"
        first, second = ("x0", "x1") if arm else ("rdi", "rsi")
        f = functions(Path(folder), arch, source)
        # Registers before the one that is read are passed too.
        for name in ("f_reads", "f_outer"):
            assert evidence(f[name]) == {first: "possible", second: "possible"}, f[name]
            why = {a["register"]: a["reason"] for a in call(f[name])["call"]["arguments"]}
            assert "the called function reads it" in why[second] and "the called function" not in why[first], why
        for name in ("f_clears", "f_again") + (() if arm else ("f_saves",)):
            assert evidence(f[name]) == {} and f"{first} to " in call(f[name])["text"], f[name]
        # A reachable arm reads the unchanged second input.
        assert evidence(f["f_late"]) == {first: "possible", second: "possible"}, f["f_late"]
        assert "the called function reads it" in call(f["f_late"])["call"]["arguments"][1]["reason"]
        assert evidence(f["f_set"]) == {first: "possible", second: "likely"}, f["f_set"]

        line = call(f["f_probe"])
        size = "x9" if arm else "rax"
        text = "\n".join(l["text"] for l in f["f_probe"])
        assert evidence(f["f_probe"]) == {size: "likely"} and "stack probe" in line["text"], line
        assert {second, "x10" if arm else "r10"} <= set(line["call"]["kept"]), line
        assert line["call"]["unknownResults"] == (["x16"] if arm else []), line
        assert "possible further arguments" not in line["text"] and not line["call"]["stackArgumentsMayBeMissing"], line
        # Both values are from before the call.
        after = [l for l in f["f_probe"] if l["text"].startswith("x0 = " if arm else "rax = rsi")]
        assert after and after[-1]["confidence"] == "inferred", text

        # The slot's address is used, so only the called function shows its purpose.
        slots = call(f["f_list"])["call"]["stackArguments"]
        assert [(s["offset"], s["evidence"]) for s in slots] == [(0, "possible"), (8, "possible")][:2 if arm else 1], f["f_list"]
        assert "may belong to a local object" in slots[0]["reason"], slots
        # On x86-64 this one uses its stack arguments behind a branch only.
        assert call(f["f_plain"])["call"]["stackArguments"] == [] and call(f["f_plain"])["call"]["stackArgumentsMayBeMissing"], f["f_plain"]
print("PASS best-effort call arguments from the called function, and the stack probe")
