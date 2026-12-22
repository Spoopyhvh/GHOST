"""8-bit compares, CCMP, CCMN and BT, against rules written out by hand.

The reference is plain C from the architecture manuals: it is not GHOST's text
and not the CPU. All three must agree. Counters make sure that a false CCMP
condition and a BT index beyond the register really occur.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
# Condition: C over the flags n, z, c, v. On x86 c is the borrow.
ARM_CC = {"eq": "z", "ne": "!z", "hs": "c", "lo": "!c", "mi": "n", "pl": "!n", "vs": "v", "vc": "!v", "hi": "c && !z",
          "ls": "!(c && !z)", "ge": "n == v", "lt": "n != v", "gt": "!z && n == v", "le": "z || n != v"}
X86_CC = {"e": "z", "ne": "!z", "b": "c", "ae": "!c", "be": "c || z", "a": "!c && !z", "l": "n != v", "ge": "n == v",
          "le": "z || n != v", "g": "!z && n == v", "s": "n", "ns": "!n"}


def arm():
    """name: (assembly, reference statements, counter name)"""
    out = {}
    for bits, r in ((64, "x"), (32, "w")):
        for m in ("ccmp", "ccmn"):
            for first in ("eq", "lo", "gt"):  # decides whether the comparison happens
                for nzcv in (0, 2, 4, 9, 15):
                    for cc, test in ARM_CC.items():
                        out[f"{m}{bits}_{first}_{nzcv}_{cc}"] = (
                            f"cmp {r}2,{r}3\n {m} {r}0,{r}1,#{nzcv},{first}\n cset w0,{cc}",
                            f"SUB(uint{bits}_t, c_, d_, 1); if ({ARM_CC[first]}) {{ {'SUB' if m == 'ccmp' else 'ADD'}SET(uint{bits}_t, a_, b_, 1); }}"
                            f" else {{ rare++; n = {nzcv >> 3 & 1}; z = {nzcv >> 2 & 1}; c = {nzcv >> 1 & 1}; v = {nzcv & 1}; }} return {test};")
    return out


def x86():
    out = {}
    for cc, test in X86_CC.items():
        for name, asm, right in (("registers", "cmp dil,sil", "b_"), ("number", "cmp dil,-56", "200"), ("memory", "mov [rsp-1],sil\n cmp dil,[rsp-1]", "b_")):
            out[f"cmp8_{name}_{cc}"] = (f"{asm}\n set{cc} al\n movzx eax,al", f"SUB(uint8_t, a_, {right}, 0); return {test};")
            out[f"cmp8_{name}_j{cc}"] = (f"{asm}\n j{cc} 1f\n mov eax,7\n ret\n1: mov eax,9", f"SUB(uint8_t, a_, {right}, 0); return ({test}) ? 9 : 7;")
    for bits, (a, b) in {64: ("rdi", "rsi"), 32: ("edi", "esi"), 16: ("di", "si")}.items():
        for cc, test in {"b": "bit", "ae": "!bit"}.items():
            out[f"bt{bits}_{cc}"] = (f"bt {a},{b}\n set{cc} al\n movzx eax,al",
                                     f"rare += (uint{bits}_t)b_ >= {bits}; int bit = a_ >> (b_ % {bits}) & 1; return {test};")
        for n in (0, bits - 1, bits, bits + 5, 200):  # the assembler keeps a large number, the CPU reduces it
            out[f"bt{bits}_{n}"] = (f"bt {a},{n}\n setb al\n movzx eax,al", f"rare += {n} >= {bits}; return a_ >> ({n} % {bits}) & 1;")
        # BT leaves the zero flag of the compare before it alone.
        out[f"bt{bits}_keeps_zero"] = (f"cmp rdx,rcx\n bt {a},{b}\n sete al\n movzx eax,al", f"rare += (uint{bits}_t)b_ >= {bits}; return c_ == d_;")
    return out


PRELUDE = r"""#include <stdint.h>
#include <stdio.h>
typedef uint64_t flags_t;
typedef uint64_t function(uint64_t, uint64_t, uint64_t, uint64_t);
_Alignas(16) static unsigned char stack[256];
static long long runs, rare;
/* Flags of l - r and l + r. `inverse`: A64 sets carry when there is no borrow. */
#define SUBSET(T, L, R, inverse) do { T l = (T)(L), r = (T)(R), x = (T)(l - r); int top = 8 * sizeof(T) - 1; \
  n = x >> top & 1; z = x == 0; c = inverse ? l >= r : l < r; v = (l >> top & 1) != (r >> top & 1) && (x >> top & 1) != (l >> top & 1); } while (0)
#define ADDSET(T, L, R, inverse) do { T l = (T)(L), r = (T)(R), x = (T)(l + r); int top = 8 * sizeof(T) - 1; \
  n = x >> top & 1; z = x == 0; c = ((unsigned __int128)l + r) >> (top + 1) & 1; v = (l >> top & 1) == (r >> top & 1) && (x >> top & 1) != (l >> top & 1); } while (0)
#define SUB(T, L, R, inverse) int n, z, c, v; SUBSET(T, L, R, inverse)
static const uint64_t edge[] = {0, 1, 31, 32, 33, 63, 64, 65, 0x7f, 0x80, 0xff, 0x7fffffff, 0x80000000, 0xffffffff, 0x100000000,
  0x7fffffffffffffff, 0x8000000000000000, 0xffffffffffffffff};
enum { edges = sizeof edge / sizeof *edge };
static uint64_t state = 0x9e3779b97f4a7c15;
static uint64_t next(void) { state ^= state << 13; state ^= state >> 7; state ^= state << 17; return state; }
static uint64_t pick(void) { uint64_t v = next(); return v % 3 ? v >> 8 >> (v % 56) : edge[(v >> 8) % edges]; }
static int one(const char *name, function *cpu, function *text, function *rule, uint64_t a, uint64_t b, uint64_t c, uint64_t d) {
  uint64_t x = cpu(a, b, c, d), y = text(a, b, c, d), z = rule(a, b, c, d);
  runs++;
  if (x == y && y == z) return 0;
  printf("%s(%llx, %llx, %llx, %llx): CPU %llx, text %llx, rule %llx\n", name, (long long)a, (long long)b, (long long)c, (long long)d,
         (long long)x, (long long)y, (long long)z);
  return 1;
}
static int check(const char *name, function *cpu, function *text, function *rule, int bytes, int needed) {
  rare = 0;
  if (bytes) { /* every pair of bytes, with noise in the bits that must not count */
    for (int i = 0; i < 65536; i++)
      if (one(name, cpu, text, rule, (next() & ~0xffull) | (i & 255), (next() & ~0xffull) | i >> 8, 0, 0)) return 1;
  } else
    for (int i = 0; i < 6000; i++) {
      uint64_t c = pick(), d = i % 3 ? pick() : c, a = pick(), b = i % 4 ? pick() : a;
      if (one(name, cpu, text, rule, a, b, c, d)) return 1;
    }
  if (needed && (!rare || (needed > 1 && rare == runs))) { printf("%s: the special case never ran\n", name); return 1; }
  return 0;
}
"""


def run(*args):
    return subprocess.run([str(a) for a in args], capture_output=True, text=True, timeout=120)


def lines(tmp, arch, cases):
    asm, obj = tmp / f"{arch}.s", tmp / f"{arch}.o"
    asm.write_text((".p2align 2\n" if arch == "arm64" else ".intel_syntax noprefix\n") +
                   "".join(f".globl _f_{n}\n_f_{n}:\n {b}\n ret\n" for n, b in cases.items()))
    made = run("clang", "-arch", arch, "-c", asm, "-o", obj)
    assert made.returncode == 0, made.stderr[:2000]
    report = json.loads(run(CLI, obj, "auto", "0", "65536", "--best-effort").stdout)
    return obj, {f["name"][3:]: f["semantic"] for f in report["functions"]}


def verify(tmp, arch, cases):
    obj, found = lines(tmp, arch, {n: c[0] for n, c in cases.items()})
    assert set(found) == set(cases)
    names = ("x0", "x1", "x2", "x3", "sp") if arch == "arm64" else ("rdi", "rsi", "rdx", "rcx", "rsp")
    known = dict(zip(names, ("a", "b", "c", "d", "(uint64_t)(stack + 128)")))
    source, calls = [PRELUDE], []
    for name, (_, rule, *_rest) in cases.items():
        assert found[name]["status"] == "partial", name  # never claimed as fully modeled
        body = []
        for l in found[name]["bestEffort"]["lines"]:
            assert l["confidence"] == "modeled" and "__" not in l["text"], (arch, name, l)
            body.append(re.sub(r"\bin_(\w+)", lambda m: known.get(m[1], "0xbad0bad0bad0bad0ull"), l["text"]))
        args = "uint64_t a, uint64_t b, uint64_t c, uint64_t d"
        source.append(f"extern function f_{name};\nstatic uint64_t t_{name}({args}) {{\n" + "\n".join(body) + "\n}\n" +
                      f"static uint64_t r_{name}({args.replace(',', '_,')}_) {{ {rule} }}")
        needed = 0 if "rare" not in rule or re.fullmatch(r"bt\d+_\d+", name) else 1
        calls.append(f'bad += check("{name}", f_{name}, t_{name}, r_{name}, {int(name.startswith("cmp8"))}, {needed});')
    source.append("int main(void) { int bad = 0;\n" + "\n".join(calls) + '\nprintf("%lld\\n", runs); return bad != 0; }')
    (tmp / f"{arch}.c").write_text("\n".join(source))
    made = run("clang", "-arch", arch, "-O1", "-w", "-fsanitize=undefined", "-fno-sanitize=alignment", "-fno-sanitize-recover=all", tmp / f"{arch}.c", obj, "-o", tmp / arch)
    assert made.returncode == 0, made.stderr[:3000]
    done = run(tmp / arch)
    assert done.returncode == 0, (arch, done.stdout[-3000:], done.stderr[-500:])
    return len(cases), int(done.stdout.split()[-1])


with tempfile.TemporaryDirectory(prefix="ghost-flag-rules-") as folder:
    tmp = Path(folder)
    a, x = verify(tmp, "arm64", arm()), verify(tmp, "x86_64", x86())
    # With a register index BT reaches memory beyond the operand. Not modeled.
    _, found = lines(tmp, "x86_64", {"far": "bt qword ptr [rdi],rsi\n setb al\n movzx eax,al"})
    rows = found["far"]["bestEffort"]["lines"]
    assert any("__bt" in l["text"] for l in rows) and rows[-1]["confidence"] == "unverified", rows
print(f"PASS 8-bit compares, ccmp, ccmn and bt against written rules and the CPU: arm64 {a[0]} functions, {a[1]} runs; x86_64 {x[0]} functions, {x[1]} runs")
