"""Exact integer operations of best-effort output, against the CPU.

Every function is assembly around one instruction. Every printed line must be
labeled modeled and use no undefined name. The text is compiled as C and must
return the same value, and leave the same memory, for all combinations of edge
values and for random ones. A second set reads each flag after each operation
that sets flags, through a branch, a set and a move, and where paths merge.
"""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
ARM_CONDITIONS = "eq ne hs lo hi ls ge lt gt le mi pl vs vc".split()
X86_CONDITIONS = "e ne b ae be a l ge le g s ns".split()
SMALL = {64: ("rax", "rsi", "rdx", "rcx"), 32: ("eax", "esi", "edx", "ecx"), 16: ("ax", "si", "dx", "cx"), 8: ("al", "sil", "dl", "cl")}
SIZE = {8: "byte", 16: "word", 32: "dword", 64: "qword"}


def arm():
    """(values, memory): name to body. x0 to x3 are inputs."""
    out = {}
    for r, bits in (("x", 64), ("w", 32)):
        a, b, c, d = (f"{r}{n}" for n in range(4))
        zero = r + "zr"
        for m in ("lsl", "lsr", "asr", "ror"):
            out[f"{m}{bits}"] = f"{m} {a},{b},{c}"
            out[f"{m}{bits}_same"] = f"{m} {a},{a},{a}"
            out[f"{m}{bits}_by"] = f"{m} {a},{b},#{bits - 3}"
        for at, width in ((0, 1), (3, 5), (0, bits - 1), (bits - 9, 9), (7, 16)):
            for m in ("ubfiz", "sbfiz", "ubfx", "sbfx", "bfi", "bfxil"):
                out[f"{m}{bits}_{at}_{width}"] = f"{m} {a},{b},#{at},#{width}"
        out[f"bfi{bits}_self"] = f"bfi {a},{a},#4,#9"
        out[f"bfc{bits}"] = f"mov {b},#0\n bfi {a},{b},#4,#9"
        out[f"extr{bits}"] = f"extr {a},{b},{c},#13"
        for m in ("add", "sub", "and", "orr", "eor", "bic", "orn", "eon"):
            for shift in ("lsl", "lsr", "asr") + (() if m in ("add", "sub") else ("ror",)):
                out[f"{m}{bits}_{shift}"] = f"{m} {a},{b},{c},{shift} #7"
            out[f"{m}{bits}_plain"] = f"{m} {a},{b},{c}"
        for m in ("add", "sub"):
            for e in ("uxtb", "uxth", "uxtw", "sxtb", "sxth", "sxtw"):
                out[f"{m}{bits}_{e}"] = f"{m} {a},{b},w2,{e} #2"
        for shift in ("", ",lsl #3", ",asr #5"):
            tail = re.sub(r"\W", "", shift)
            out[f"neg{bits}{tail}"] = f"neg {a},{b}{shift}"
            out[f"mvn{bits}{tail}"] = f"mvn {a},{b}{shift}"
        for e in ("sxtb", "sxth", "uxtb", "uxth"):
            out[f"{e}{bits}"] = f"{e} {a if e[0] == 's' else 'w0'},w1"
        for cc in ARM_CONDITIONS:
            for m, body in {"cset": f"cset {a},{cc}", "csetm": f"csetm {a},{cc}", "cinc": f"cinc {a},{c},{cc}", "cinv": f"cinv {a},{c},{cc}",
                            "cneg": f"cneg {a},{c},{cc}", "csel": f"csel {a},{c},{d},{cc}", "csinv": f"csinv {a},{c},{d},{cc}",
                            "csneg": f"csneg {a},{c},{d},{cc}", "csinc": f"csinc {a},{c},{d},{cc}", "csel_zero": f"csel {a},{zero},{d},{cc}"}.items():
                out[f"{m}{bits}_{cc}"] = f"cmp {a},{b}\n {body}"
    out["sxtw"] = "sxtw x0,w1"
    # Every condition after everything that sets flags.
    sets = {}
    for r, bits in (("x", 64), ("w", 32)):
        a, b, c = (f"{r}{n}" for n in range(3))
        for m in ("cmp", "cmn", "tst"):
            sets[f"{m}{bits}"] = f"{m} {a},{b}"
            sets[f"{m}{bits}_shift"] = f"{m} {a},{b},asr #3"
        sets[f"cmp{bits}_extend"] = f"cmp {a},w1,sxtb #1"
        sets[f"cmp{bits}_number"] = f"cmp {a},#7"
        for m in ("adds", "subs", "ands", "bics"):
            sets[f"{m}{bits}"] = f"{m} {c},{a},{b}"
            sets[f"{m}{bits}_over"] = f"{m} {a},{a},{b},lsl #1"
        for n, (m, second) in enumerate((("ccmp", b), ("ccmn", b), ("ccmp", "#7"), ("ccmn", "#31"))):
            for flags, first in ((0, "ne"), (4, "eq"), (2, "hi"), (9, "lt"), (15, "mi")):
                sets[f"{m}{bits}_{n}_{flags}"] = f"cmp {c},{r}3\n {m} {a},{second},#{flags},{first}"
        sets[f"ccmp{bits}_twice"] = f"cmp {a},#0\n ccmp {b},#0,#4,ne\n ccmp {c},{a},#8,ge"
        sets[f"negs{bits}"] = f"negs {c},{b}"
        for m in ("adcs", "sbcs"):
            sets[f"{m}{bits}"] = f"cmp x2,x3\n {m} {a},{a},{b}"
        sets[f"ngcs{bits}"] = f"cmp x2,x3\n ngcs {a},{b}"
        out[f"wide_add{bits}"] = f"adds {a},{a},{c}\n adc {a},{b},{r}3"
        out[f"wide_sub{bits}"] = f"subs {a},{a},{c}\n sbc {a},{b},{r}3"
        out[f"ngc{bits}"] = f"cmp {a},{c}\n ngc {a},{b}"
    for name, body in sets.items():
        for cc in ARM_CONDITIONS:
            out[f"{name}_{cc}"] = f"{body}\n cset x9,{cc}\n eor x0,x0,x9"
            out[f"{name}_j{cc}"] = f"{body}\n b.{cc} 1f\n add x0,x0,#7\n1:"
    for cc in ARM_CONDITIONS:  # different comparisons reach one condition
        out[f"merge_{cc}"] = f"cbz x2,1f\n cmp x0,x1\n b 2f\n1: tst w0,w1\n2: cset x0,{cc}"
        out[f"merge_width_{cc}"] = f"tbz x2,#3,1f\n cmp x0,x1\n b 2f\n1: cmn w0,w3\n2: b.{cc} 3f\n mov x0,#5\n3:"
    return out, {
        "neon_xor": "ldp q0,q1,[x0]\n eor v1.16b,v0.16b,v1.16b\n str q1,[x0]",
        "neon_clear": "eor v2.16b,v1.16b,v1.16b\n str q2,[x0]",
        "pair": "ldp q0,q1,[x0]\n stp q1,q0,[x0,#16]",
        "unaligned": "ldur q2,[x0,#1]\n str q2,[x0,#32]",
        "zero": "movi v0.16b,#0\n str q0,[x0]",
    }


def x86():
    out, memory = {}, {}
    sets = {}  # flag producers; the value is the conditions they define
    every, no_overflow = X86_CONDITIONS, "e ne b ae be a s ns".split()
    for bits, (a, b, c, d) in SMALL.items():
        start = "mov rax,rdi\n "
        out[f"mov{bits}"] = f"{start}mov {a},{b}"
        out[f"mov{bits}_number"] = f"{start}mov {a},-5"
        for m in ("add", "sub", "and", "or", "xor", "adc", "sbb"):
            before = "cmp rdx,rcx\n " if m in ("adc", "sbb") else ""
            sets[f"{m}{bits}"] = f"{start}{before}{m} {a},{b}", every
            sets[f"{m}{bits}_number"] = f"{start}{before}{m} {a},-3", every
            memory[f"{m}{bits}_to"] = f"{before}{m} {SIZE[bits]} ptr [rdi+rsi*8+16],{c}"
            memory[f"{m}{bits}_from"] = f"mov rax,rcx\n {before}{m} {a},[rdi+32]"
            memory[f"{m}{bits}_to_number"] = f"{before}{m} {SIZE[bits]} ptr [rdi+rsi*8+16],-3"
        out[f"sbb{bits}_self"] = f"{start}cmp rdi,rsi\n sbb {a},{a}"
        out[f"xor{bits}_self"] = f"{start}xor {a},{a}"
        for m in ("cmp", "test"):
            sets[f"{m}{bits}"] = f"{start}{m} {a},{b}", every
            sets[f"{m}{bits}_number"] = f"{start}{m} {a},17", every
            sets[f"{m}{bits}_self"] = f"{start}{m} {a},{a}", every
            for cc in every:
                memory[f"{m}{bits}_memory_{cc}"] = f"{m} {SIZE[bits]} ptr [rdi+8],{c}\n mov eax,3\n j{cc} 1f\n mov eax,4\n1:"
            memory[f"{m}{bits}_memory_number"] = f"{m} {SIZE[bits]} ptr [rdi+8],0\n setl al\n movzx eax,al"
        for m in ("neg", "not", "inc", "dec"):
            if m == "not":
                out[f"{m}{bits}"] = f"{start}{m} {a}"
            else:
                before = "cmp rsi,rdx\n " if m != "neg" else ""
                sets[f"{m}{bits}"] = f"{start}{before}{m} {a}", every
            memory[f"{m}{bits}_to"] = f"{m} {SIZE[bits]} ptr [rdi+rsi*8]"
        for m in ("shl", "shr", "sar", "rol", "ror"):
            for n in (1, 3, bits - 1):
                defined = every if n == 1 else no_overflow
                before = "cmp rsi,rdx\n " if m[0] == "r" else ""
                sets[f"{m}{bits}_{n}"] = f"{start}{before}{m} {a},{n}", defined
            out[f"{m}{bits}_cl"] = f"{start}{m} {a},cl"
            carry = no_overflow if bits > 16 or m[0] == "r" else ["e", "ne", "s", "ns"]
            sets[f"{m}{bits}_cl"] = f"{start}cmp rsi,rdx\n {m} {a},cl", carry  # a count of zero keeps the old flags
            memory[f"{m}{bits}_to"] = f"{m} {SIZE[bits]} ptr [rdi+rsi*8],5"
            memory[f"{m}{bits}_to_cl"] = f"{m} {SIZE[bits]} ptr [rdi+rsi*8],cl"
        if bits > 16:
            for m in ("shld", "shrd"):
                sets[f"{m}{bits}"] = f"{start}{m} {a},{b},11", no_overflow
                sets[f"{m}{bits}_cl"] = f"{start}cmp rsi,rdx\n {m} {a},{b},cl", no_overflow
                memory[f"{m}{bits}_to"] = f"{m} {SIZE[bits]} ptr [rdi+8],{c},7"
        if bits > 8:
            for m in ("bt", "bts", "btr", "btc"):
                sets[f"{m}{bits}"] = f"{start}cmp rsi,rdx\n {m} {a},{b}", ["e", "ne", "b", "ae", "be", "a"]
                sets[f"{m}{bits}_number"] = f"{start}{m} {a},{bits - 2}", ["b", "ae"]
            for cc in every:
                out[f"cmov{bits}_{cc}"] = f"{start}cmp rdi,rsi\n cmov{cc} {a},{c}"
                memory[f"cmov{bits}_{cc}"] = f"mov rax,rcx\n cmp rcx,rdx\n cmov{cc} {a},[rdi+24]"
        for to, (x, *_) in SMALL.items():
            if to > bits and (bits < 32 or to == 64):
                move = "movsxd" if bits == 32 else "movsx"
                out[f"{move}{bits}_{to}"] = f"{start}{move} {x},{b}"
                if bits < 32:
                    out[f"movzx{bits}_{to}"] = f"{start}movzx {x},{b}"
    for m, args in (("mov", "ah,dl"), ("mov", "al,ah"), ("add", "ah,dl"), ("xor", "ah,ah"), ("movzx", "eax,ah"), ("movsx", "eax,ah"),
                    ("sub", "al,ah"), ("mov", "ah,9")):
        out[f"high_{m}_{re.sub(',', '_', args)}"] = f"mov rax,rdi\n {m} {args}"
    sets["high_cmp"] = "mov rax,rdi\n cmp ah,dl", every
    sets["high_test"] = "mov rax,rdi\n test ah,4", every
    out["cwde"] = "mov rax,rdi\n cwde"
    for name, (body, conditions) in sets.items():
        out[name] = body
        for cc in conditions:
            out[f"{name}_set{cc}"] = f"{body}\n set{cc} r8b\n movzx r8d,r8b\n lea rax,[rax+r8*2]"
            out[f"{name}_j{cc}"] = f"{body}\n j{cc} 1f\n add rax,7\n1:"
        if "b" in conditions:  # the carry goes into a wider number
            out[f"{name}_adc"] = f"{body}\n adc rax,0"
    for cc in X86_CONDITIONS:
        out[f"set{cc}"] = f"mov rax,rdi\n cmp rdi,rsi\n set{cc} al"
        out[f"set{cc}_high"] = f"mov rax,rdi\n cmp rdi,rsi\n set{cc} ah"
        memory[f"set{cc}"] = f"cmp rcx,rdx\n set{cc} byte ptr [rdi+rsi*8]"
        out[f"merge_{cc}"] = f"mov rax,rdi\n test rdx,rdx\n je 1f\n cmp rdi,rsi\n jmp 2f\n1: test edi,esi\n2: set{cc} al"
        out[f"merge_width_{cc}"] = f"mov rax,rdi\n test dl,4\n je 1f\n cmp dil,sil\n jmp 2f\n1: add ax,cx\n2: j{cc} 3f\n mov eax,5\n3:"
    # A function that only stores returns a fixed value.
    for move in ("movdqa", "movdqu", "movapd", "movupd"):
        offset = 1 if move in ("movdqu", "movupd") else 0
        memory[move] = f"{move} xmm0,[rdi+{offset}]\n {move} xmm1,xmm0\n {move} [rdi+{32+offset}],xmm1"
    for op in ("pxor", "xorpd"):
        memory[op] = f"movups xmm0,[rdi]\n movups xmm1,[rdi+16]\n {op} xmm1,xmm0\n movups [rdi],xmm1"
    memory.update({
        "unaligned": "movups xmm0,[rdi+1]\n movups [rdi+7],xmm0",
        "aligned": "movaps xmm1,[rdi]\n movaps xmm2,xmm1\n movaps [rdi+32],xmm2",
        "zero": "xorps xmm0,xmm0\n movups [rdi+3],xmm0",
        "vector_xor": "movups xmm0,[rdi]\n movups xmm1,[rdi+16]\n xorps xmm0,xmm1\n movups [rdi],xmm0",
    })
    return out, {n: "mov eax,1\n " + b for n, b in memory.items()}


PRELUDE = r"""#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef unsigned __int128 vector_t;
typedef uint64_t flags_t;
typedef uint64_t function(uint64_t, uint64_t, uint64_t, uint64_t);
_Alignas(16) static unsigned char stack[256], start[128], after[128], memory[128];
static const uint64_t edge[] = {0, 1, 2, 7, 0x7f, 0x80, 0xff, 0x100, 0x7fff, 0x8000, 0xffff, 0x7fffffff, 0x80000000, 0xffffffff, 0x100000000,
  0x7fffffffffffffff, 0x8000000000000000, 0xffffffff80000000, 0xffffffffffffff80, 0xffffffffffffffff};
enum { edges = sizeof edge / sizeof *edge };
static uint64_t state = 0x9e3779b97f4a7c15;
static uint64_t next(void) { state ^= state << 13; state ^= state >> 7; state ^= state << 17; return state; }
/* Whole random words, short ones, edges, and values next to an edge. */
static uint64_t pick(void) {
  uint64_t v = next(), e = edge[next() % edges];
  switch (next() % 4) { case 0: return v; case 1: return v >> (next() % 64); case 2: return e; default: return e + v % 5 - 2; }
}
static long long runs;
static int one(const char *name, function *f, function *g, uint64_t a, uint64_t b, uint64_t c, uint64_t d, int in_memory) {
  if (in_memory) { a = (uint64_t)memory; b %= 8; for (int i = 0; i < 16; i++) { uint64_t v = pick(); memcpy(start + 8 * i, &v, 8); } }
  memcpy(memory, start, sizeof memory);
  uint64_t x = f(a, b, c, d);
  memcpy(after, memory, sizeof memory);
  memcpy(memory, start, sizeof memory);
  uint64_t y = g(a, b, c, d);
  runs++;
  if (x == y && !memcmp(after, memory, sizeof memory)) return 0;
  printf("%s(%llx, %llx, %llx, %llx): CPU %llx, text %llx%s\n", name, (long long)a, (long long)b, (long long)c, (long long)d,
         (long long)x, (long long)y, x == y ? ", memory differs" : "");
  return 1;
}
static int check(const char *name, function *f, function *g, int in_memory) {
  for (int i = 0; i < edges * edges; i++)
    if (one(name, f, g, edge[i % edges], edge[i / edges], edge[(i * 7 + i / edges) % edges], edge[(i * 3 + 5) % edges], in_memory)) return 1;
  for (int i = 0; i < 1500; i++) {
    uint64_t a = pick(), b = i % 5 ? pick() : a;
    if (one(name, f, g, a, b, pick(), i % 3 ? pick() : next() % 70, in_memory)) return 1;
  }
  return 0;
}
"""


def run(*args):
    return subprocess.run([str(a) for a in args], capture_output=True, text=True, timeout=300)


def verify(tmp, arch, shard, cases):
    asm, obj = tmp / f"{arch}-{shard}.s", tmp / f"{arch}-{shard}.o"
    asm.write_text((".p2align 2\n" if arch == "arm64" else ".intel_syntax noprefix\n") +
                   "".join(f".globl _f_{n}\n_f_{n}:\n {b}\n ret\n" for n, b in cases.items()))
    made = run("clang", "-arch", arch, "-c", asm, "-o", obj)
    assert made.returncode == 0, made.stderr[:3000]
    made = run(CLI, obj, "auto", "0", "65536", "--best-effort")
    assert made.returncode == 0, made.stderr
    report = json.loads(made.stdout)
    names = ("x0", "x1", "x2", "x3", "sp") if arch == "arm64" else ("rdi", "rsi", "rdx", "rcx", "rsp")
    known = dict(zip(names, ("a", "b", "c", "d", "(uint64_t)(stack + 128)")))
    source, calls, modeled, wrong = [PRELUDE], [], 0, []
    for f in report["functions"]:
        name = f["name"][1:]
        if f["semantic"]["status"] == "modeled":
            modeled += 1
            continue
        body, best = [], f["semantic"]["bestEffort"]
        if best["status"] != "available":
            wrong.append((name, best["reason"]))
            continue
        for l in best["lines"]:
            if l["confidence"] != "modeled" or "__" in l["text"]:
                wrong.append((name, l["confidence"], l["text"]))
            body.append(re.sub(r"\bin_(\w+)", lambda m: known.get(m[1], "0xbad0bad0bad0bad0ull"), l["text"]))
        body = [t + ";" if re.fullmatch(r"\s*block_\d+:", t) else t for t in body]
        source.append(f"extern function {name};\nstatic uint64_t r_{name}(uint64_t a, uint64_t b, uint64_t c, uint64_t d) {{\n" +
                      "\n".join(body) + "\n}")
        calls.append(f'bad += check("{name}", {name}, r_{name}, {int(name.startswith("f_m_"))});')
    assert not wrong, (arch, len(wrong), wrong[:12])
    source.append("int main(void) { int bad = 0;\n" + "\n".join(calls) + '\nprintf("%lld\\n", runs); return bad > 100 ? 100 : bad; }')
    main, exe = tmp / f"{arch}-{shard}.c", tmp / f"{arch}-{shard}"
    main.write_text("\n".join(source))
    made = run("clang", "-arch", arch, "-O1", "-w", "-fsanitize=undefined", "-fno-sanitize=alignment", "-fno-sanitize-recover=all", main, obj, "-o", exe)
    assert made.returncode == 0, made.stderr[:3000]
    done = run(exe)
    assert done.returncode == 0, (arch, done.returncode, done.stdout[-3000:], done.stderr[-1000:])
    return len(calls), modeled, int(done.stdout.split()[-1])


def shards(size=150):
    for arch, (values, memory) in (("arm64", arm()), ("x86_64", x86())):
        cases = list({**values, **{"m_" + n: b for n, b in memory.items()}}.items())
        for k in range(0, len(cases), size):
            yield arch, k // size, dict(cases[k:k + size])


with tempfile.TemporaryDirectory(prefix="ghost-integers-") as folder:
    # Each shard is one compiler and one test process.
    with ThreadPoolExecutor(min(8, os.cpu_count() or 1)) as pool:
        work = list(shards())
        rows = list(pool.map(lambda w: verify(Path(folder), *w), work))
    total = {}
    for (arch, _, cases), (checked, modeled, runs) in zip(work, rows):
        assert checked + modeled == len(cases), (arch, len(cases), checked, modeled)
        old = total.get(arch, (0, 0))
        total[arch] = old[0] + checked, old[1] + runs
    assert all(checked > 500 for checked, _ in total.values()), total
print("PASS exact integer operations against the CPU: " +
      "; ".join(f"{arch} {checked} functions, {runs} runs" for arch, (checked, runs) in total.items()))
