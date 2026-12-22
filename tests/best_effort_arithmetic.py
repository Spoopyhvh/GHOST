"""Multiplication with a high half or accumulator, and division, against the CPU.

Every function is assembly around one instruction. The printed text is compiled
as C and must give the same result, or the same divide error, for all
combinations of edge values and for random ones.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")

ARM = {name.replace(" ", "_"): f" {text}\n ret" for name, text in {
    "umulh": "umulh x0,x0,x1", "umulh same": "umulh x0,x0,x0", "smulh": "smulh x0,x0,x1",
    "madd": "madd x0,x0,x1,x2", "madd w": "madd w0,w0,w1,w2", "msub": "msub x0,x0,x1,x2", "msub w": "msub w0,w0,w1,w2",
    "msub alias": "msub x0,x1,x2,x0", "mneg": "mneg x0,x0,x1", "mneg w": "mneg w0,w0,w1",
    "udiv": "udiv x0,x0,x1", "udiv w": "udiv w0,w0,w1", "sdiv": "sdiv x0,x0,x1", "sdiv w": "sdiv w0,w0,w1",
    "modulo": "sdiv x9,x0,x1\n msub x0,x9,x1,x0", "constant divide": "mov x9,#-100\n mov x10,#7\n sdiv x9,x9,x10\n udiv x10,x10,xzr\n madd x0,x9,x0,x10",
    "umull": "umull x0,w0,w1", "smull": "smull x0,w0,w1", "smaddl": "smaddl x0,w0,w1,x2", "smsubl": "smsubl x0,w0,w1,x2",
    "umaddl": "umaddl x0,w0,w1,x2", "umsubl": "umsubl x0,w0,w1,x2", "smnegl": "smnegl x0,w0,w1", "umnegl": "umnegl x0,w0,w1",
    "keeps flags": "cmp x0,x1\n umulh x3,x0,x1\n madd x3,x3,x2,x0\n csel x0,x3,x1,lo",
    "constant": "mov x9,#-3\n mov x10,#7\n smulh x9,x9,x10\n umulh x11,x0,x10\n msub x0,x9,x10,x11",
    "remainder": "umulh x9,x0,x1\n lsr x9,x9,#15\n msub x0,x9,x2,x0",
}.items()}


def x86():
    out = {}
    for bits, (a, b, c, d, t) in {64: ("rax", "rsi", "rdx", "rcx", "r8"), 32: ("eax", "esi", "edx", "ecx", "r8d")}.items():
        start = " mov rax,rdi\n"
        for m in ("mul", "imul"):
            out[f"{m}{bits}_low"] = f"{start} {m} {b}\n ret"
            out[f"{m}{bits}_high"] = f"{start} {m} {b}\n mov rax,rdx\n ret"
            out[f"{m}{bits}_rdx"] = f"{start} {m} {c}\n sub rax,rdx\n ret"  # a factor is overwritten
            out[f"{m}{bits}_self"] = f"{start} {m} {a}\n xor rax,rdx\n ret"
            out[f"{m}{bits}_memory"] = f" mov [rsp-16],rsi\n{start} {m} {'qword' if bits == 64 else 'dword'} ptr [rsp-16]\n lea rax,[rax+rdx*2]\n ret"
            for cc in ("o", "no", "b", "ae"):
                out[f"{m}{bits}_set{cc}"] = f"{start} {m} {b}\n set{cc} cl\n movzx eax,cl\n ret"
                out[f"{m}{bits}_j{cc}"] = f"{start} {m} {b}\n j{cc} 1f\n mov eax,7\n ret\n1: mov eax,9\n ret"
                out[f"{m}{bits}_cmov{cc}"] = f"{start} {m} {b}\n cmov{cc} rax,rcx\n ret"
        out[f"imul{bits}_two"] = f"{start} imul {a},{b}\n cmovo rax,rcx\n ret"
        out[f"imul{bits}_three"] = f" imul {a},{b},-1234567\n cmovno rax,rcx\n ret"
        out[f"imul{bits}_two_memory"] = f" mov [rsp-16],rsi\n{start} imul {a},[rsp-16]\n cmovb rax,rcx\n ret"
        for m in ("div", "idiv"):
            out[f"{m}{bits}_quotient"] = f"{start} {m} {b}\n ret"  # rdx is any value
            out[f"{m}{bits}_remainder"] = f"{start} {m} {b}\n mov rax,rdx\n ret"
            out[f"{m}{bits}_both"] = f"{start} {m} {b}\n lea rax,[rax+rdx*4]\n ret"
            out[f"{m}{bits}_unused"] = f"{start} {m} {b}\n mov eax,3\n ret"  # still faults
            out[f"{m}{bits}_by_rdx"] = f"{start} {m} {c}\n xor rax,rdx\n ret"
            out[f"{m}{bits}_by_rax"] = f"{start} {m} {a}\n xor rax,rdx\n ret"
            extend = "xor edx,edx" if m == "div" else "cqo" if bits == 64 else "cdq"
            out[f"{m}{bits}_extended"] = f"{start} {extend}\n {m} {b}\n lea rax,[rax+rdx*4]\n ret"
            out[f"{m}{bits}_zero_high"] = f"{start} xor edx,edx\n {m} {b}\n lea rax,[rax+rdx*4]\n ret"
            out[f"{m}{bits}_memory"] = f" mov [rsp-16],rsi\n{start} {m} {'qword' if bits == 64 else 'dword'} ptr [rsp-16]\n lea rax,[rax+rdx*4]\n ret"
    out["cdqe"] = " mov eax,edi\n cdqe\n ret"
    out["constant"] = " mov rax,-100\n cqo\n mov esi,7\n idiv rsi\n lea rax,[rax+rdx*4]\n add rax,rdi\n ret"
    return out


PRELUDE = """#include <stdint.h>
#include <stdio.h>
#include <setjmp.h>
#include <signal.h>
typedef unsigned __int128 uint128_t; typedef __int128 int128_t;
static sigjmp_buf out;
static void fault(int n) { (void)n; siglongjmp(out, 1); }
static _Noreturn void raise_divide_error(void) { siglongjmp(out, 1); }
typedef uint64_t function(uint64_t, uint64_t, uint64_t, uint64_t);
_Alignas(16) static unsigned char stack[256];
static const uint64_t edge[] = {0, 1, 2, 3, 7, 0x7fffffff, 0x80000000, 0xffffffff, 0x100000000, 0x7fffffffffffffff,
  0x8000000000000000, 0x8000000000000001, 0xfffffffffffffffe, 0xffffffffffffffff, 0xffffffff80000000};
static uint64_t state = 0x9e3779b97f4a7c15;
static uint64_t next(void) { state ^= state << 13; state ^= state >> 7; state ^= state << 17; return state >> (state % 64); }
static long long faults, runs;
static int one(const char *name, function *f, function *g, uint64_t a, uint64_t b, uint64_t c, uint64_t d) {
  volatile uint64_t x = 0, y = 0; volatile int p = 0, q = 0;
  if (sigsetjmp(out, 1)) p = 1; else x = f(a, b, c, d);
  if (sigsetjmp(out, 0)) q = 1; else y = g(a, b, c, d);
  runs++; faults += p;
  if (p == q && x == y) return 0;
  printf("%s(%llx, %llx, %llx, %llx): CPU %llx fault %d, text %llx fault %d\\n", name, (long long)a, (long long)b,
         (long long)c, (long long)d, (long long)x, p, (long long)y, q);
  return 1;
}
static int check(const char *name, function *f, function *g) {
  enum { n = sizeof edge / sizeof *edge };
  for (int i = 0; i < n * n * n; i++)
    if (one(name, f, g, edge[i % n], edge[i / n % n], edge[i / n / n], 0x1122334455667788)) return 1;
  for (int i = 0; i < RANDOM; i++) {
    uint64_t b = next(), c = next();
    /* Half of the rounds keep a 128-bit quotient small enough to exist. */
    if (one(name, f, g, next(), b, i & 1 && b ? c % b : c, next())) return 1;
  }
  return 0;
}
"""


def run(*args):
    return subprocess.run([str(a) for a in args], capture_output=True, text=True, timeout=100)


def verify(tmp, arch, cases):
    asm, obj = tmp / f"{arch}.s", tmp / f"{arch}.o"
    asm.write_text((".p2align 2\n" if arch == "arm64" else ".intel_syntax noprefix\n") +
                   "".join(f".globl _f_{n}\n_f_{n}:\n{body}\n" for n, body in cases.items()))
    made = run("clang", "-arch", arch, "-c", asm, "-o", obj)
    assert made.returncode == 0, made.stderr
    report = json.loads(run(CLI, obj, "--best-effort").stdout)
    names = ("x0", "x1", "x2", "x3", "sp") if arch == "arm64" else ("rdi", "rsi", "rdx", "rcx", "rsp")
    known = dict(zip(names, ("a", "b", "c", "d", "(uint64_t)(stack + 128)")))
    source, calls = [f"#define RANDOM 6000", PRELUDE], []
    for f in report["functions"]:
        if f["semantic"]["status"] == "modeled":
            continue
        name, body = f["name"][1:], []
        for l in f["semantic"]["bestEffort"]["lines"]:
            assert l["confidence"] == "modeled" and "__" not in l["text"], (arch, name, l)
            body.append(re.sub(r"\bin_(\w+)", lambda m: known.get(m[1], "0xbad0bad0bad0bad0ull"), l["text"]))
        source.append(f"extern function {name};\nstatic uint64_t r_{name}(uint64_t a, uint64_t b, uint64_t c, uint64_t d) {{\n" +
                      "\n".join(body) + "\n}")
        calls.append(f'bad += check("{name}", {name}, r_{name});')
    source.append("int main(void) { int bad = 0; signal(SIGFPE, fault);\n" + "\n".join(calls) +
                  '\nprintf("%lld %lld\\n", runs, faults); return bad; }')
    main, exe = tmp / f"{arch}.c", tmp / arch
    main.write_text("\n".join(source))
    made = run("clang", "-arch", arch, "-O1", "-w", "-fsanitize=undefined", "-fno-sanitize=alignment", "-fno-sanitize-recover=all", main, obj, "-o", exe)
    assert made.returncode == 0, made.stderr[:3000]
    result = run(exe)
    assert result.returncode == 0, (arch, result.returncode, result.stdout[-2000:], result.stderr[-1000:])
    runs, faults = map(int, result.stdout.split())
    return len(calls), runs, faults


def text(tmp, arch, body):
    asm, obj = tmp / "t.s", tmp / "t.o"
    asm.write_text((".p2align 2\n" if arch == "arm64" else ".intel_syntax noprefix\n") + f".globl _t\n_t:\n{body}\n")
    assert run("clang", "-arch", arch, "-c", asm, "-o", obj).returncode == 0
    return json.loads(run(CLI, obj, "--best-effort").stdout)["functions"][0]["semantic"]["bestEffort"]["lines"]


with tempfile.TemporaryDirectory(prefix="ghost-arithmetic-") as folder:
    tmp = Path(folder)
    arm, intel = verify(tmp, "arm64", ARM), verify(tmp, "x86_64", x86())
    # umaddl and umsubl are fully modeled elsewhere, so they can be skipped here.
    assert arm[0] >= len(ARM) - 2 and arm[2] == 0 and intel[0] >= len(x86()) - 1 and intel[2] > 10000, (arm, intel)
    # Flags that a multiplication or division leaves undefined stay unknown.
    for op, jump in (("mul rsi", "je"), ("mul rsi", "js"), ("imul rax,rsi", "jg"), ("div rsi", "jb"), ("idiv rsi", "jo")):
        lines = text(tmp, "x86_64", f" mov rax,rdi\n {op}\n {jump} 1f\n mov eax,7\n ret\n1: mov eax,9\n ret")
        branch = [l for l in lines if l["ir"] == "branch" and "if" in l["text"]]
        assert branch and all(f"__cond_{jump}(flags)" in l["text"] and l["confidence"] == "unverified" for l in branch), (op, jump, branch)
    # Overflow after an ordinary subtraction is still outside the model.
    lines = text(tmp, "x86_64", " mov rax,rdi\n mul rsi\n sub rax,rcx\n jo 1f\n mov eax,7\n ret\n1: mov eax,9\n ret")
    assert any("__cond_jo(flags)" in l["text"] for l in lines)
    # Results are no better than their inputs, and byte forms stay unknown.
    lines = text(tmp, "arm64", " rbit x1,x1\n umulh x0,x0,x1\n ret")
    assert [l["confidence"] for l in lines if "uint128_t" in l["text"]] == ["unverified"], lines
    assert any("__div" in l["text"] for l in text(tmp, "x86_64", " mov rax,rdi\n div sil\n ret"))
print(f"PASS wide multiplication and division against the CPU: arm64 {arm[0]} functions, {arm[1]} runs; "
      f"x86-64 {intel[0]} functions, {intel[1]} runs, {intel[2]} divide errors")
