"""Best-effort pseudocode for functions with unsupported instructions."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")

# rbit / bswap: known register effects, no integer model.
# svc / cpuid: no trusted effects, so every register is clobbered.
ARM = """
.globl _merge, _merge_clobber, _merge_same, _loop_clobber, _loop_keep, _call_input, _store_input, _straight
.globl _flags_unknown, _flags_partial, _indirect, _loop_body, _tail, _unused, _merge_modeled, _trap
.p2align 2
_merge: mov w8,#7
 cbz w0,1f
 rbit w8,w1
1: mov w0,w8
 ret
_merge_clobber: mov w8,#7
 cbz w0,1f
 svc #0x80
1: mov w0,w8
 ret
_merge_same: mov w9,#0
 cbz w0,1f
 rbit w9,w1
 mov w8,#7
 b 2f
1: mov w8,#7
2: mov w0,w8
 ret
_loop_clobber: mov w8,#7
1: mov w9,w8
 rbit w8,w1
 subs w0,w0,#1
 b.ne 1b
 mov w0,w9
 ret
_loop_keep: mov w8,#7
1: mov w9,w8
 rbit w10,w1
 subs w0,w0,#1
 b.ne 1b
 mov w0,w9
 ret
_loop_body: mov w8,#7
1: cbz w0,3f
 cbz w1,2f
 svc #0x80
2: sub w0,w0,#1
 b 1b
3: mov w0,w8
 ret
_call_input: mov w9,#41
 bl _extern
 mov w0,#0
 ret
_store_input: mov w9,#41
 str w9,[x1]
 mov w0,#0
 ret
_straight: mov w8,#7
 rbit w8,w8
 add w0,w8,#1
 ret
_unused: mov w9,#41
 rbit w10,w9
 mov w0,#0
 ret
_flags_unknown: cmp w0,#1
 fcmp d0,d1
 b.eq 1f
 mov w0,#2
 ret
1: mov w0,#3
 ret
_flags_partial: cmp w0,#1
 cbz w1,1f
 msr nzcv,x2
1: b.eq 2f
 mov w0,#2
 ret
2: mov w0,#3
 ret
_indirect: mov w8,#7
 cbz w0,1f
 mov w8,#9
 br x1
1: mov w0,w8
 ret
_tail: rbit w0,w0
 b _extern
_trap: rbit w0,w0
 cbz w0,1f
 ret
1: brk #1
_merge_modeled: mov w8,#7
 cbz w0,1f
 mov w8,#7
1: mov w0,w8
 ret
"""
X86 = """
.intel_syntax noprefix
.globl _merge, _merge_clobber, _merge_same, _loop_clobber, _loop_keep, _call_input, _store_input, _straight
.globl _flags_unknown, _flags_partial, _indirect, _loop_body, _tail, _unused, _merge_modeled, _trap, _counted, _kept
_merge: mov r8d,7
 test edi,edi
 je 1f
 bswap r8d
1: mov eax,r8d
 ret
_merge_clobber: mov r8d,7
 test edi,edi
 je 1f
 cpuid
1: mov eax,r8d
 ret
_merge_same: test edi,edi
 je 1f
 bswap esi
 mov r8d,7
 jmp 2f
1: mov r8d,7
2: mov eax,r8d
 ret
_loop_clobber: mov r8d,7
1: mov r9d,r8d
 bswap r8d
 sub edi,1
 jne 1b
 mov eax,r9d
 ret
_loop_keep: mov r8d,7
1: mov r9d,r8d
 bswap r10d
 sub edi,1
 jne 1b
 mov eax,r9d
 ret
_loop_body: mov r8d,7
1: test edi,edi
 je 3f
 test esi,esi
 je 2f
 syscall
2: sub edi,1
 jmp 1b
3: mov eax,r8d
 ret
_call_input: mov r9d,41
 call _extern
 mov eax,0
 ret
_store_input: mov r9d,41
 mov [rsi],r9d
 mov eax,0
 ret
_straight: mov r8d,7
 bswap r8d
 mov eax,r8d
 add eax,1
 ret
_unused: mov r9d,41
 mov r10d,r9d
 bswap r10d
 mov eax,0
 ret
_flags_unknown: cmp edi,1
 ucomisd xmm0,xmm1
 jb 1f
 mov eax,2
 ret
1: mov eax,3
 ret
_flags_partial: cmp edi,1
 mov eax,0
 je 3f
 popfq
3: jne 2f
 mov eax,2
 ret
2: mov eax,3
 ret
_indirect: mov r8d,7
 test edi,edi
 je 1f
 mov r8d,9
 jmp rsi
1: mov eax,r8d
 ret
_tail: bswap edi
 jmp _extern
_trap: bswap edi
 test edi,edi
 je 1f
 ret
1: ud2
_merge_modeled: mov r8d,7
 test edi,edi
 je 1f
 mov r8d,7
1: mov eax,r8d
 ret
_counted: mov r8d,7
1: bswap r8d
 loop 1b
 mov eax,r8d
 ret
_kept: mov r8d,7
 mov eax,r8d
 test edi,edi
 cmovs eax,esi
 ret
"""


def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True, timeout=60).stdout


def functions(tmp, arch, source):
    asm, obj = tmp / f"{arch}.s", tmp / f"{arch}.o"
    asm.write_text(source)
    run("clang", "-arch", arch, "-c", asm, "-o", obj)
    report = json.loads(run(CLI, obj, "--best-effort"))
    instructions = {i["address"] for i in report["instructions"]}
    for f in report["functions"]:
        for line in f["semantic"].get("bestEffort", {}).get("lines", []):
            assert line["address"] in instructions, (f["name"], line)
    return {f["name"][1:]: f for f in report["functions"]}


def check(tmp, arch, source):
    fns = functions(tmp, arch, source)
    arm = arch == "arm64"
    temp, copy, result, op = ("x8", "x9", "x0", "__rbit") if arm else ("r8", "r9", "rax", "__bswap")
    wild = "__svc()" if arm else "__cpuid()"

    def text(name):
        body = fns[name]["semantic"]["bestEffort"]
        assert body["status"] == "available", (name, body)
        return "\n".join(line["text"] for line in body["lines"])

    def assigned(name, register):
        return re.findall(rf"^\s*{register} = (.*);", text(name), re.M)

    # Fully modeled functions get no extra field. The rest never claim it.
    assert fns["merge_modeled"]["semantic"]["status"] == "modeled"
    for name, f in fns.items():
        s = f["semantic"]
        assert ("bestEffort" in s) == (s["status"] != "modeled"), name
        if s["status"] != "modeled":
            assert s["status"] == "partial" and not s["lines"] and not s["ssa"], name
            assert s["normalizedDigest"] is None, name

    # A constant on one path must not survive a clobber on the other.
    for name in ("merge", "merge_clobber"):
        assert "7" in assigned(name, temp)[0], text(name)
        assert assigned(name, result)[-1].endswith(temp + ")"), text(name)
        assert f"return {result};" in text(name), text(name)
    assert wild in text("merge_clobber")
    # Equal constants on both paths are still folded: the fix is not a blanket.
    assert "7" in assigned("merge_same", result)[-1], text("merge_same")

    # Loop-carried clobber: the first iteration sees 7, later ones do not.
    assert assigned("loop_clobber", copy)[-1].endswith(temp + ")"), text("loop_clobber")
    assert "7" in assigned("loop_keep", copy)[-1], text("loop_keep")
    assert op in text("loop_clobber")
    assert assigned("loop_body", result)[-1].endswith(temp + ")"), text("loop_body")
    # Straight-line reuse after an unknown write.
    assert temp in assigned("straight", result)[-1] or result in assigned("straight", result)[-1]
    assert "8" not in re.findall(r"return (.*);", text("straight"))[0], text("straight")

    # Values used only by an unknown call or store stay visible, and so do the
    # operations, although nothing reads their results.
    assert "41" in assigned("call_input", copy)[0], text("call_input")
    # x9 is not an argument register. r9 is the sixth one on System V.
    assert "__call();" in text("call_input") if arm else re.search(
        r"__call\(.*r9 /\* likely \*/\);", text("call_input")), text("call_input")
    assert "41" in assigned("store_input", copy)[0], text("store_input")
    store = f"*(uint32_t *)({'x1' if arm else 'rsi'}) = (uint32_t)({copy});"
    assert store in text("store_input"), text("store_input")
    assert op in text("unused") and "41" in assigned("unused", copy)[0], text("unused")

    # Flags written by an unsupported instruction never reuse the comparison.
    assert re.search(r"if \(!?\(?__cond_\w+\(flags\)", text("flags_unknown")), text("flags_unknown")
    assert re.search(r"__cond_\w+\(flags\)", text("flags_partial")), text("flags_partial")
    assert "flags = __flags_compare(" in text("flags_partial"), text("flags_partial")

    # Control flow that cannot be resolved stays visible.
    assert "indirect target unresolved" in text("indirect"), text("indirect")
    assert fns["indirect"]["semantic"]["bestEffort"]["style"] == "labels"
    assert assigned("indirect", result)[-1].endswith(temp + ")"), text("indirect")
    assert "__jump();" in text("tail"), text("tail")
    assert "__trap();" in text("trap"), text("trap")
    if not arm:
        assert "__cond_loop(rcx" in text("counted"), text("counted")
        assert "rcx = __unknown();" in text("counted"), text("counted")
        assert "7" in assigned("kept", "rax")[0], text("kept")
    return len(fns)


def oversized(tmp):
    """Too many blocks: current status and a stated reason, never a body."""
    body = "".join(f" cbz w0,{n}f\n rbit w1,w1\n{n}:\n" for n in range(1, 140))
    fns = functions(tmp, "arm64", ".globl _big\n.p2align 2\n_big:\n" + body + " ret\n")
    s = fns["big"]["semantic"]
    assert s["status"] == "budget" and s["bestEffort"]["status"] == "unavailable"
    assert "256 blocks or 1024 instructions" in s["bestEffort"]["reason"]


with tempfile.TemporaryDirectory(prefix="ghost-best-effort-") as temp:
    count = [check(Path(temp), "arm64", ARM), check(Path(temp), "x86_64", X86)]
    oversized(Path(temp))
print(f"PASS best-effort merges, loops, flags, calls, stores and jumps in {sum(count)} functions")
