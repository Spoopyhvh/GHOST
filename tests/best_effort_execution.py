"""Run recovered best-effort C against the original machine code.

Only functions whose body has no call, intrinsic or unknown value qualify: the
printed text is then complete C. Both versions get the same arguments and the
same memory. The return value and every byte of that memory must match.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
ROUNDS = 400
# Every function takes (memory, memory, number, number) and may touch the 512
# bytes at each pointer. Numbers are masked before they are used as indexes.
SOURCE = r"""
#include <stdint.h>
typedef uint8_t u8; typedef uint16_t u16; typedef uint32_t u32; typedef uint64_t u64;
struct item { u8 kind; int8_t delta; u16 count; int32_t weight; u64 total; struct item *next; };
u64 f_bytes(u8 *a, u8 *b, u64 n, u64 v) { u64 s = 0; n &= 63; for (u64 i = 0; i < n; i++) { s = s * 31 + a[i]; b[i] = (u8)(s ^ v); } return s; }
u64 f_words(u16 *a, u32 *b, u64 n, u64 v) { u32 s = (u32)v; n &= 31; for (u64 i = 0; i < n; i++) { s += a[i]; b[i] = s; } return s; }
u64 f_signed(int8_t *a, int16_t *b, u64 n, u64 v) { int64_t s = (int64_t)v; n &= 63; for (u64 i = 0; i < n; i++) s += (int64_t)a[i] * 3 - b[i]; return (u64)s; }
u64 f_struct(struct item *a, struct item *b, u64 n, u64 v) { a->count += b->kind; a->weight -= b->delta; a->total ^= v; b->total = a->total + n; return (u64)(int64_t)a->weight + a->count; }
u64 f_swap(u64 *a, u64 *b, u64 n, u64 v) { n &= 15; for (u64 i = 0; i <= n; i++) { u64 t = a[i]; a[i] = b[n - i]; b[n - i] = t; } return a[0] ^ v; }
u64 f_count(u32 *a, u32 *b, u64 n, u64 v) { u64 c = 0; n &= 63; for (u64 i = 0; i < n; i++) { if (a[i] == (u32)v) c++; else if (a[i] < b[i]) c += 2; else a[i] = (u32)i; } return c; }
u64 f_locals(u32 *a, u32 *b, u64 n, u64 v) { volatile u32 x = a[n & 7]; volatile u16 y = (u16)v; volatile u64 z = b[1]; x += y; z -= x; y ^= (u16)z; return x + y + z; }
u64 f_matrix(u32 *a, u32 *b, u64 n, u64 v) { n &= 3; for (u64 i = 0; i <= n; i++) for (u64 j = 0; j <= n; j++) b[i * 4 + j] = a[j * 4 + i] + (u32)v; return b[n]; }
u64 f_copyback(u8 *a, u8 *b, u64 n, u64 v) { n &= 127; while (n) { n--; a[n] = b[n]; if (b[n] == (u8)v) break; } return n; }
u64 f_overlap(u8 *a, u8 *b, u64 n, u64 v) { *(u64 *)(a + 1) = v; *(u16 *)(a + 4) = (u16)n; b[0] = a[5]; return *(u32 *)(a + 3); }
"""
# Hand-written cases with the frame, writeback and pair forms.
ASM = {
    "arm64": """.p2align 2
.globl _a_pairs, _a_frame, _a_index, _a_same, _a_table
_a_pairs: ldp x8,x9,[x0]
 ldp x0,x10,[x0,#16]
 stp x9,x8,[x1,#8]
 stp w10,w0,[x1],#4
 str x8,[x1,#32]!
 add x0,x8,x10
 add x0,x0,x9
 ret
_a_frame: stp x29,x30,[sp,#-64]!
 mov x29,sp
 stp x19,x20,[sp,#16]
 ldr x19,[x0]
 ldrsw x20,[x1,#4]
 str x19,[sp,#40]
 strb w3,[x29,#42]
 str x2,[sp,#48]
 ldur x8,[sp,#42]
 ldr x9,[x29,#40]
 str x8,[x0,#8]
 add x0,x9,x20
 ldp x19,x20,[sp,#16]
 ldp x29,x30,[sp],#64
 ret
_a_index: and x2,x2,#15
 ldrb w8,[x0,w2,uxtw]
 ldrsh x9,[x0,x2,lsl #1]
 mov x10,#16
 sub x10,x10,x2
 ldr w11,[x1,x10,lsl #2]
 str w11,[x0,w2,sxtw #2]
 add x0,x8,x9
 ret
_a_same: sub sp,sp,#32
 str x2,[sp,#8]
 strh w3,[sp,#10]
 ldr w8,[sp,#8]
 ldr x9,[sp,#8]
 str x9,[x1]
 mov x0,x8
 add sp,sp,#32
 ret
_a_table: and x2,x2,#7
 str xzr,[x0,x2,lsl #3]
 ldrsb w8,[x1,x2]
 ldrsb x9,[x1,#9]
 strh w8,[x0,#6]
 str x9,[x0,#72]
 mov x0,x8
 ret
""",
    "x86_64": """.intel_syntax noprefix
.globl _a_pairs, _a_frame, _a_index, _a_same, _a_table
_a_pairs: mov rax,[rdi]
 mov r8,[rdi+8]
 mov rdi,[rdi+16]
 mov [rsi+8],r8
 mov [rsi],edi
 add rax,[rsi+24]
 add dword ptr [rsi+40],7
 sub qword ptr [rsi+48],rax
 xor [rsi+56],edx
 ret
_a_frame: push rbp
 mov rbp,rsp
 push rbx
 push r12
 sub rsp,32
 mov rbx,[rdi]
 movsxd r12,dword ptr [rsi+4]
 mov [rbp-40],rbx
 mov [rbp-38],cl
 mov [rbp-32],rdx
 mov r8,[rsp+10]
 mov rax,[rsp+8]
 mov [rdi+8],r8
 add rax,r12
 add rsp,32
 pop r12
 pop rbx
 pop rbp
 ret
_a_index: and edx,15
 movzx eax,byte ptr [rdi+rdx]
 movsx r8,word ptr [rdi+rdx*2]
 mov r9d,[rsi+rdx*4+16]
 mov [rdi+rdx*4],r9d
 add rax,r8
 ret
_a_same: sub rsp,24
 mov [rsp+8],rdx
 mov [rsp+10],cx
 mov r8d,[rsp+8]
 mov r9,[rsp+8]
 mov [rsi],r9
 mov rax,r8
 add rsp,24
 ret
_a_table: and edx,7
 mov qword ptr [rdi+rdx*8],0
 mov eax,[rsi]
 mov al,[rsi+rdx]
 mov ax,[rsi+8]
 mov byte ptr [rdi+6],-3
 mov word ptr [rdi+72],-2
 mov [rdi+80],ah
 cmp eax,[rsi+4]
 jb 1f
 test dword ptr [rsi+12],16
 je 1f
 add rax,1
1: ret
"""}
DRIVER = r"""
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
static uint64_t state = 0x9e3779b97f4a7c15ull;
static uint64_t next(void) { state ^= state << 13; state ^= state >> 7; state ^= state << 17; return state; }
typedef uint64_t original(uint64_t, uint64_t, uint64_t, uint64_t);
typedef uint64_t recovered(uint64_t, uint64_t, uint64_t, uint64_t, uint64_t);
_Alignas(16) static unsigned char start[1024], one[1024], stack[4096];
/* Both runs use the same addresses, so pointers cannot explain a difference. */
_Alignas(16) static unsigned char memory[1024];
static int run(const char *name, original *f, recovered *g) {
  for (int round = 0; round < ROUNDS; round++) {
    for (size_t i = 0; i < sizeof start; i++) start[i] = round % 3 == 0 ? (unsigned char)next() : round % 3 == 1 ? (unsigned char)(next() & 1) * 0xff : (unsigned char)(next() % 5);
    uint64_t n = next(), v = round % 2 ? next() : next() % 5, a = (uint64_t)memory, b = a + (round % 7 == 6 ? 8 : 512);
    memcpy(memory, start, sizeof memory);
    uint64_t x = f(a, b, n, v);
    memcpy(one, memory, sizeof memory);
    memcpy(memory, start, sizeof memory);
    for (size_t i = 0; i < sizeof stack; i++) stack[i] = (unsigned char)next();
    uint64_t y = g(a, b, n, v, (uint64_t)(stack + sizeof stack - 512));
    if (x != y) { printf("%s MISMATCH return %llx %llx round %d\n", name, (unsigned long long)x, (unsigned long long)y, round); return 1; }
    if (memcmp(one, memory, sizeof memory)) { printf("%s MISMATCH memory round %d\n", name, round); return 1; }
  }
  printf("%s ok\n", name);
  return 0;
}
"""
ARGUMENTS = {"arm64": ("x0", "x1", "x2", "x3", "sp"), "x86_64": ("rdi", "rsi", "rdx", "rcx", "rsp")}


def run(*args):
    return subprocess.run([str(a) for a in args], capture_output=True, text=True, timeout=60)


def recover(function, arch):
    """The printed lines as a C function, or the reason why they are not C."""
    semantic = function["semantic"]
    body = semantic.get("bestEffort")
    if not body or body["status"] != "available":
        return None, "no best-effort body: " + semantic["status"]
    known, declared, code = dict(zip(ARGUMENTS[arch], ("a", "b", "n", "v", "top"))), set(), []
    for line in body["lines"]:
        if line["ir"] == "unreached":
            continue
        text = re.sub(r"/\*.*?\*/", "", line["text"]).strip()
        if line["ir"].startswith("unknown") or "__" in text or text.startswith(("flags_t", "vector_t")):
            return None, "operation outside the model: " + text[:50]
        if line["ir"] == "variable":
            match = re.fullmatch(r"uint64_t (\w+)(?: = in_\1)?;", text)
            assert match, text
            # Other entry registers get a recognizable value. A correct body
            # only saves and restores them.
            value = known.get(match[1], "0xbad0bad0bad0bad0ull") if "in_" in text else "0"
            text = f"uint64_t {match[1]} = {value};"
        code.append(text)
    assert not any("in_" in c for c in code)
    # A label needs a statement after it in C.
    code = [c + ";" if re.fullmatch(r"block_\d+:", c) else c for c in code]
    return "\n  ".join(code), None


with tempfile.TemporaryDirectory(prefix="ghost-execution-") as folder:
    tmp = Path(folder)
    (tmp / "f.c").write_text(SOURCE)
    compared, declined, accesses = {}, [], 0
    for arch, assembly in ASM.items():
        (tmp / f"{arch}.s").write_text(assembly)
        builds = [(level, ["-O" + level, "-fno-vectorize", "-fno-slp-vectorize", "-fno-stack-protector", tmp / "f.c"]) for level in "012s"]
        builds.append(("asm", [tmp / f"{arch}.s"]))
        for level, arguments in builds:
            library = tmp / f"{arch}-{level}.dylib"
            made = run("clang", "-arch", arch, "-dynamiclib", "-fno-strict-aliasing", *arguments, "-o", library)
            assert made.returncode == 0, made.stderr
            report = json.loads(run(CLI, library, "--best-effort").stdout)
            source, calls = ["#include <stdint.h>", f"#define ROUNDS {ROUNDS}", DRIVER], []
            for f in report["functions"]:
                name = f["name"][1:]
                if f["semantic"]["status"] == "modeled" or not re.match(r"[fa]_", name):
                    continue
                code, reason = recover(f, arch)
                if reason:
                    declined.append((arch, level, name, reason))
                    continue
                accesses += sum(l["ir"].startswith("memory.") for l in f["semantic"]["bestEffort"]["lines"])
                source.append(f"original {name};\nstatic uint64_t r_{name}(uint64_t a, uint64_t b, uint64_t n, uint64_t v, uint64_t top) {{\n  {code}\n}}")
                calls.append(f'  bad += run("{name}", {name}, r_{name});')
            source.append("int main(void) {\n  int bad = 0;\n" + "\n".join(calls) + "\n  return bad;\n}")
            driver, program = tmp / f"{arch}-{level}.c", tmp / f"{arch}-{level}"
            driver.write_text("\n".join(source))
            made = run("clang", "-arch", arch, "-O1", "-fno-strict-aliasing", "-w", driver, library, "-o", program)
            assert made.returncode == 0, made.stderr[:3000]
            result = run(program)
            assert result.returncode == 0 and "MISMATCH" not in result.stdout, (arch, level, result.returncode, result.stdout[-600:])
            assert result.stdout.count(" ok") == len(calls)
            compared[arch, level] = len(calls)
    for arch in ASM:
        assert compared[arch, "asm"] == 5, (compared, declined)
        assert sum(n for (a, _), n in compared.items() if a == arch) >= 25, (compared, declined)
functions = sum(compared.values())
if os.environ.get("GHOST_TEST_VERBOSE"):
    print(*declined, sep="\n")
print(f"PASS recovered code against original machine code: {functions} functions, {accesses} loads and stores, "
      f"{functions * ROUNDS} runs, return values and memory identical; {len(declined)} declined")
