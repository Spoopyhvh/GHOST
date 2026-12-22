"""Exact stack-pointer arithmetic and entry-relative offsets in best-effort output.

Three independent checks: hand-written offsets, the compiler's own unwind
tables, and running the printed arithmetic next to the original machine code.
"""
import json
import os
from pathlib import Path
import random
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")

# "name: expected offsets of every line that assigns the pointer, in order".
# None means the line must say that the offset is unknown.
ARM = {
    "frame": ([-32, 0], "sub sp,sp,#32\n str x0,[sp,#8]\n bl _ext\n add sp,sp,#32\n ret"),
    "writeback": ([-16, -48, -16, 0], "stp x29,x30,[sp,#-16]!\n str x19,[sp,#-32]!\n bl _ext\n ldr x19,[sp],#32\n ldp x29,x30,[sp],#16\n ret"),
    "restored": ([-16, -80, -16, 0], "stp x29,x30,[sp,#-16]!\n mov x29,sp\n sub sp,sp,#64\n bl _ext\n mov sp,x29\n ldp x29,x30,[sp],#16\n ret"),
    "large": ([-4096, -4112, -4096, 0], "sub sp,sp,#1,lsl #12\n sub sp,sp,#16\n bl _ext\n add sp,sp,#16\n add sp,sp,#1,lsl #12\n ret"),
    "same": ([-16, -32, -32, 0], "sub sp,sp,#16\n cbz x0,1f\n sub sp,sp,#16\n bl _ext\n b 2f\n1: sub sp,sp,#16\n2: str x1,[sp]\n add sp,sp,#32\n ret"),
    "differs": ([-16, -48, None], "sub sp,sp,#16\n cbz x0,1f\n sub sp,sp,#32\n1: str x1,[sp]\n add sp,sp,#16\n ret"),
    "grows": ([None, None], "1: sub sp,sp,#16\n str x1,[sp]\n subs x0,x0,#1\n b.ne 1b\n add sp,sp,#16\n ret"),
    "aligned": ([-16, None, -16, 0], "stp x29,x30,[sp,#-16]!\n mov x29,sp\n sub x9,sp,#64\n and sp,x9,#0xffffffffffffffe0\n bl _ext\n mov sp,x29\n ldp x29,x30,[sp],#16\n ret"),
    "variable": ([None, None], "sub sp,sp,x0\n str x1,[sp]\n add sp,sp,x0\n ret"),
    "constant": ([-8192, 0], "mov x9,#8192\n sub sp,sp,x9\n str x1,[sp]\n add sp,sp,#2,lsl #12\n ret"),
    "loaded": ([-16, None], "sub sp,sp,#16\n ldr x9,[x0]\n mov sp,x9\n ret"),
}
X86 = {
    "frame": ([-24, 0], "sub rsp,24\n mov [rsp+8],rdi\n call _ext\n add rsp,24\n ret"),
    "pushes": ([-8, -16, -24, -16, -8, 0], "push rbp\n mov rbp,rsp\n push r15\n push 5\n call _ext\n pop rcx\n pop r15\n pop rbp\n ret"),
    "leaves": ([-8, -72, 0], "push rbp\n mov rbp,rsp\n sub rsp,64\n call _ext\n leave\n ret"),
    "restored": ([-8, -16, -80, -16, -8, 0], "push rbp\n mov rbp,rsp\n push rbx\n sub rsp,64\n call _ext\n lea rsp,[rbp-8]\n pop rbx\n pop rbp\n ret"),
    "same": ([-16, -32, -32, 0], "sub rsp,16\n test rdi,rdi\n je 1f\n sub rsp,16\n call _ext\n jmp 2f\n1: sub rsp,16\n2: mov [rsp],rsi\n add rsp,32\n ret"),
    "differs": ([-16, -48, None], "sub rsp,16\n test rdi,rdi\n je 1f\n sub rsp,32\n1: mov [rsp],rsi\n add rsp,16\n ret"),
    "grows": ([None, None], "1: push rsi\n sub rdi,1\n jne 1b\n add rsp,16\n ret"),
    "aligned": ([-8, None, -8, 0], "push rbp\n mov rbp,rsp\n and rsp,-32\n call _ext\n mov rsp,rbp\n pop rbp\n ret"),
    "variable": ([None, None], "sub rsp,rdi\n mov [rsp],rsi\n add rsp,rdi\n ret"),
    "constant": ([-8192, 0], "mov eax,8192\n sub rsp,rax\n mov [rsp],rsi\n add rsp,8192\n ret"),
    "loaded": ([None, None], "pop rsp\n push rsi\n ret"),
}
# Only stack arithmetic, so the printed text can run. Values are relative to
# the entry pointer or depend on it only through its magnitude and low bits.
ARM_RUN = {
    "offset": "mov x9,sp\n sub sp,sp,#48\n add x10,sp,#16\n mov sp,x9\n sub x0,x9,x10\n ret",
    "extend": "mov x9,sp\n add x10,sp,w0,sxtw #2\n sub x0,x10,x9\n ret",
    "zeroextend": "mov x9,sp\n sub x10,sp,w0,uxtw #3\n sub x0,x10,x9\n ret",
    "scaled": "mov x9,sp\n add x10,sp,x0,lsl #3\n sub x0,x10,x9\n ret",
    "page": "mov x9,sp\n sub sp,sp,#3,lsl #12\n mov x10,sp\n add sp,sp,#3,lsl #12\n sub x0,x9,x10\n ret",
    "align": "mov x9,sp\n sub x10,sp,#40\n and sp,x10,#0xfffffffffffffff0\n mov x10,sp\n mov sp,x9\n sub x0,x9,x10\n ret",
}
X86_RUN = {
    "offset": "mov r9,rsp\n sub rsp,40\n lea rax,[rsp+rdi*8+16]\n add rsp,40\n sub rax,r9\n ret",
    "align": "mov r9,rsp\n sub rsp,40\n and rsp,-16\n mov rax,rsp\n mov rsp,r9\n sub rax,r9\n ret",
    "lea": "mov r9,rsp\n lea rsp,[rsp-72]\n mov rax,rsp\n lea rsp,[rsp+72]\n sub rax,r9\n ret",
}
for cc in ("eq", "ne", "lo", "hs", "hi", "ls", "lt", "ge", "gt", "le"):
    ARM_RUN["cmp_" + cc] = f"mov x9,#5\n mov x10,#9\n cmp sp,x0\n csel x0,x9,x10,{cc}\n ret"
    ARM_RUN["subs_" + cc] = f"mov x9,#5\n mov x10,#9\n subs x11,sp,#16\n csel x0,x9,x10,{cc}\n ret"
for cc in ("e", "ne", "b", "ae", "a", "be", "l", "ge", "g", "le"):
    for op in ("add", "sub", "cmp"):
        X86_RUN[f"{op}_{cc}"] = f"mov eax,5\n mov r8d,9\n mov r9,rsp\n {op} rsp,rdi\n mov rsp,r9\n cmov{cc} rax,r8\n ret"
    X86_RUN["and_" + cc] = f"mov eax,5\n mov r8d,9\n mov r9,rsp\n and rsp,-16\n mov rsp,r9\n cmov{cc} rax,r8\n ret"

C = """
void ext(void *, long);
long leaf(long a) { return a * 3; }
long saved(long a, long b, long c) { ext(0, a); ext(0, b); return a + b + c; }
long locals(long a) { long x[9]; ext(x, a); return x[a & 7]; }
long loop(long n) { long s = 0; for (long i = 0; i < n; i++) { long t = i; ext(&t, n); s += t; } return s; }
long branch(long a, long b) { if (a) { char big[300]; ext(big, b); return big[b & 255]; } return b; }
long many(long a, long b, long c, long d, long e, long f, long g, long h, long i, long j) {
  ext(&j, a + b); ext(&i, c + d); return e * f + g * h + i * j + a; }
long huge(long a) { char x[9000]; ext(x, a); return x[a & 4095]; }
"""


def run(*args, **kw):
    return subprocess.run([str(a) for a in args], check=True, capture_output=True, text=True, timeout=60, **kw).stdout


def assemble(tmp, arm, functions):
    asm, obj = tmp / "in.s", tmp / "in.o"
    asm.write_text((".p2align 2\n" if arm else ".intel_syntax noprefix\n") +
                   "".join(f".globl _{n}\n_{n}: {body}\n" for n, body in functions.items()))
    run("clang", "-arch", "arm64" if arm else "x86_64", "-c", asm, "-o", obj)
    return obj


def lines(function):
    semantic = function["semantic"]
    assert semantic["status"] == "partial" and semantic["bestEffort"]["status"] == "available", function["name"]
    return semantic["bestEffort"]["lines"]


def offsets(tmp, arm, cases):
    pointer = "sp" if arm else "rsp"
    report = json.loads(run(CLI, assemble(tmp, arm, {n: body for n, (_, body) in cases.items()}), "--best-effort"))
    for f in report["functions"]:
        name = f["name"][1:]
        rows = [l for l in lines(f) if l["ir"] != "variable" and l["text"].strip().startswith(pointer + " = ")]
        text = "\n".join(l["text"] for l in lines(f))
        if name == "loaded":  # A loaded pointer is one unknown result like any other.
            assert all(l.get("stackOffset") is None for l in rows[-1:]), text
            continue
        assert all("stackOffset" in l for l in rows), text
        assert [l["stackOffset"] for l in rows] == cases[name][0], (name, [l["stackOffset"] for l in rows], text)
        # The arithmetic is exact, so nothing on these lines is unknown
        # unless a value came from a call or from memory.
        if name not in ("restored", "aligned"):
            assert all(l["confidence"] != "unverified" and "__" not in l["text"] for l in rows), (name, text)
        for l in rows:
            assert "184467440737" not in l["text"] or "&" in l["text"], l
    return len(cases)


def unwind(tmp, triple, arm):
    """The compiler states the entry-relative position of the frame register
    after each change. Compare it with the engine's offset for that change."""
    source, obj = tmp / "in.c", tmp / "in.o"
    source.write_text(C)
    checked = 0
    for flags in (["-O0"], ["-O2"], ["-O2", "-fno-omit-frame-pointer"]):
        run("clang", "-target", triple, *flags, "-fasynchronous-unwind-tables", "-fno-stack-protector",
            "-c", source, "-o", obj)
        report = json.loads(run(CLI, obj, "--best-effort"))
        size = {i["address"]: i["size"] for i in report["instructions"]}
        after = {}
        for f in report["functions"]:
            if f["semantic"]["status"] != "partial":
                continue
            for l in lines(f):
                m = re.match(r"\s*(\w+) = ", l["text"])
                if m and "stackOffset" in l and l["ir"] != "variable":
                    after[int(l["address"], 16) + size[l["address"]], m[1]] = l["stackOffset"]
        for pc, register, distance in re.findall(r"^\s+0x([0-9a-f]+): CFA=(\w+)(?:\+(\d+))?:?",
                                                run("xcrun", "dwarfdump", "--eh-frame", obj), re.M):
            register = {"wsp": "sp", "w29": "x29"}.get(register.lower(), register.lower())
            key = int(pc, 16), register
            if key in after:
                # The frame address is the caller's pointer before the call.
                want = (0 if arm else 8) - int(distance or 0)
                assert after[key] == want, (triple, flags, key, after[key], want)
                checked += 1
    assert checked > 20, (triple, checked)
    return checked


def execute(tmp, arm, cases):
    obj = assemble(tmp, arm, cases)
    report = json.loads(run(CLI, obj, "--best-effort"))
    entry = "0x7ff7b0000010ull" if arm else "0x7ff7b0000008ull"
    values = {"x0" if arm else "rdi": "a", "sp" if arm else "rsp": entry}
    source = ["#include <stdint.h>", "#include <stdio.h>", "typedef uint64_t flags_t;"]
    names = []
    for f in report["functions"]:
        name, body = f["name"][1:], []
        for l in lines(f):
            assert "__" not in l["text"] and l["confidence"] == "modeled", (name, l)
            body.append(re.sub(r"\bin_(\w+)", lambda m: values.get(m[1], "0xdeadull"), l["text"]))
        # Nothing the program did not set may decide the result.
        source += [f"extern uint64_t {name}(uint64_t);", f"static uint64_t lifted_{name}(uint64_t a) {{", *body, "}"]
        names.append(name)
    assert sorted(names) == sorted(cases)
    rng = random.Random(7)
    samples = [0, 1, 2, 15, 16, 4096, 2**31 - 1, 2**31, 2**32 - 1, 2**48, 2**63 - 1, 2**63, 2**64 - 16, 2**64 - 1]
    samples += [rng.getrandbits(16) for _ in range(20)] + [rng.getrandbits(64) | 2**56 for _ in range(60)]
    source += ["static const uint64_t s[] = {" + ",".join(f"{v}ull" for v in samples) + "};",
               "int main(void) { int bad = 0;", "for (unsigned i = 0; i < sizeof s / sizeof *s; i++) {"]
    source += [f'if ({n}(s[i]) != lifted_{n}(s[i])) {{ bad++; printf("{n} %llx: %llx, printed text %llx\\n", '
               f'(long long)s[i], (long long){n}(s[i]), (long long)lifted_{n}(s[i])); }}' for n in names]
    source += ["} return bad != 0; }"]
    main, exe = tmp / "main.c", tmp / "main"
    main.write_text("\n".join(source))
    run("clang", "-arch", "arm64" if arm else "x86_64", "-O1", "-w", main, obj, "-o", exe)
    result = subprocess.run([exe], capture_output=True, text=True, timeout=60)
    assert result.returncode == 0, result.stdout[:2000]
    return len(names) * len(samples)


with tempfile.TemporaryDirectory(prefix="ghost-best-effort-stack-") as folder:
    tmp = Path(folder)
    cases = offsets(tmp, True, ARM) + offsets(tmp, False, X86)
    rows = unwind(tmp, "aarch64-linux-gnu", True) + unwind(tmp, "x86_64-linux-gnu", False)
    runs = execute(tmp, True, ARM_RUN) + execute(tmp, False, X86_RUN)
print(f"PASS best-effort stack offsets: {cases} functions, {rows} unwind-table rows, {runs} native executions")
