"""Best-effort calls, intrinsic arguments, trust labels and instruction accounting."""
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).parent))
from pe_fixture import synthetic_pe

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
SCAFFOLD = ("variable", "label", "unreached")

ARM = """
.globl keep,constant,local,vector,target,nested,shared,paths,loop,wrapper,pre,scaled,signs,moved
.p2align 2
keep: stp x29,x30,[sp,#-32]!
 str x19,[sp,#16]
 mov x19,x1
 mov w1,#5
 bl ext
 add x0,x0,x19
 ldr x19,[sp,#16]
 ldp x29,x30,[sp],#32
 ret
constant: mov w20,#7
 mov w9,#7
 bl ext
 add x0,x20,#1
 add x1,x9,#1
 ret
local: sub sp,sp,#32
 mov w8,#7
 str w8,[sp,#8]
 add x0,sp,#8
 bl ext
 ldr w0,[sp,#8]
 add sp,sp,#32
 ret
vector: fmov d8,x0
 bl ext
 fmov x0,d8
 ret
target: mov x8,x1
 mov x1,x2
 blr x8
 ret
nested: bl ext
 bl ext
 mov w0,#1
 ret
shared: ldr x0,[x0]
 cbz x0,1f
 bl ext
1: mov w0,#0
 ret
paths: cbz w0,1f
 mov x1,#3
1: bl ext
 ret
loop: mov x19,#7
1: mov x0,x19
 bl ext
 subs x21,x21,#1
 b.ne 1b
 mov x0,x19
 ret
wrapper: sub sp,sp,#32
 stp x29,x30,[sp,#16]
 add x29,sp,#16
 str x3,[sp,#8]
 add x3,sp,#8
 bl ext
 ldp x29,x30,[sp,#16]
 add sp,sp,#32
 ret
pre: str x1,[x0,#-16]!
 ldrsb w2,[x0,#-1]
 ldrb w3,[x0],#1
 add x0,x2,x3
 ret
scaled: ldr x0,[x1,x2,lsl #3]
 ldr x1,[x1,w2,sxtw #3]
 csinc x0,x0,x1,ne
 ret
signs: rbit x1,x1
 mov w9,#5
 nop
 mov w9,#6
 add x0,x1,x9
 ret
moved: rbit x1,x1
 mov x19,x1
 mov x0,#0
 ret
"""
X86 = """
.intel_syntax noprefix
.globl keep,constant,local,target,nested,shared,paths,loop,wrapper,scaled,signs,moved,high
keep: push rbx
 mov rbx,rsi
 mov esi,5
 call ext
 add rax,rbx
 pop rbx
 ret
constant: mov r12d,7
 mov r9d,7
 call ext
 lea rax,[r12+1]
 lea rdx,[r9+1]
 ret
local: sub rsp,24
 mov dword ptr [rsp+8],7
 lea rdi,[rsp+8]
 call ext
 mov eax,dword ptr [rsp+8]
 add rsp,24
 ret
target: mov rax,rsi
 mov rsi,rdx
 call qword ptr [rax+16]
 ret
nested: call ext
 call ext
 mov eax,1
 ret
shared: mov rdi,qword ptr [rdi]
 test rdi,rdi
 je 1f
 call ext
1: mov eax,0
 ret
paths: test edi,edi
 je 1f
 mov esi,3
1: call ext
 ret
loop: mov ebx,7
1: mov edi,ebx
 call ext
 sub r12d,1
 jne 1b
 mov eax,ebx
 ret
wrapper: push rbp
 mov rbp,rsp
 sub rsp,16
 mov qword ptr [rbp-8],rcx
 lea rcx,[rbp-8]
 call ext
 add rsp,16
 pop rbp
 ret
scaled: mov rax,qword ptr [rdi+rsi*8-16]
 lea rax,[rax+rsi*4-8]
 add rax,-24
 lock add dword ptr [rdi],1
 ret
signs: bswap rsi
 mov r9d,5
 nop
 mov r9d,6
 lea rax,[rsi+r9]
 ret
moved: bswap rsi
 mov rbx,rsi
 mov eax,0
 ret
high: movzx eax,byte ptr [rdi+1]
 mov byte ptr [rdi-1],ah
 ret
"""


def run(*args):
    return subprocess.run([str(a) for a in args], check=True, capture_output=True, timeout=60).stdout


def bodies(report):
    """Every available body, after checking that nothing disappears silently."""
    out, totals = {}, {}
    for f in report["functions"]:
        s = f["semantic"]
        body = s.get("bestEffort")
        if not body or body["status"] != "available":
            continue
        reachable = {row["address"] for row in s["ir"] if row["reachable"]}
        # Independent of the engine's own count: scaffolding is not a line for
        # the instruction it happens to share an address with.
        own = {line["address"] for line in body["lines"] if line["ir"] not in SCAFFOLD and
               line["text"].strip() not in ("do {", "while (1) {")}
        omitted = {row["address"]: row for row in body["omitted"]}
        assert reachable <= own | set(omitted), (f["name"], sorted(reachable - own - set(omitted)))
        for row in omitted.values():
            assert row["kind"] in ("dead", "folded", "no-effect", "unreached") and row["reason"], (f["name"], row)
            totals[row["kind"]] = totals.get(row["kind"], 0) + 1
        totals["reachable"] = totals.get("reachable", 0) + len(reachable)
        totals["printed"] = totals.get("printed", 0) + len(reachable - set(omitted))
        for line in body["lines"]:
            assert line["confidence"] in ("modeled", "inferred", "unverified"), line
            code = re.sub(r"/\*.*?\*/", "", line["text"])
            # Offsets are signed. Plain constants and bit masks stay unsigned.
            assert not re.search(r"([+-] (\(uint64_t\)\()?|__\w+\(.*)1844674407370", code), line
            if "__" in code:
                assert line["confidence"] == "unverified", line
        out[f["name"].lstrip("_")] = body
    return out, totals


class Body:
    def __init__(self, body):
        self.body, self.lines = body, body["lines"]
        self.text = "\n".join(line["text"] for line in self.lines)

    def find(self, start):
        found = [line for line in self.lines if line["text"].strip().startswith(start) and line["ir"] != "variable"]
        assert found, (start, self.text)
        return found[-1]

    def calls(self):
        return [line["call"] for line in self.lines if "call" in line]

    def evidence(self, n=0):
        return {a["register"]: a["evidence"] for a in self.calls()[n]["arguments"]}


def check(tmp, target, arm, source, convention):
    macho = "apple" in target
    names = r"\b(ext|keep|constant|local|vector|target|nested|shared|paths|loop|wrapper|pre|scaled|signs|moved|high)\b"
    if macho:  # Keep directives and instructions such as .globl intact.
        source = re.sub(names + r"(?=[:,\n])", r"_\1", source)
    asm, obj = tmp / "in.s", tmp / "in.o"
    asm.write_text(source)
    run("clang", "-target", target, "-c", asm, "-o", obj)
    found, totals = bodies(json.loads(run(CLI, obj, "--best-effort")))
    fn = {name: Body(body) for name, body in found.items()}
    result, first, second = ("x0", "x0", "x1") if arm else ("rax", "rdi", "rsi")
    saved = "x19" if arm else "rbx"
    assert all(f.body["convention"] == convention for f in fn.values())

    # A callee-saved register survives as an inferred value. The result does not.
    f = fn["keep"]
    assert saved in f.calls()[0]["kept"] and f.calls()[0]["unknownResults"] == [result]
    assert f.calls()[0]["memory"] == "unknown"
    assert f.evidence()[second] == "likely" and f.evidence()[first] == "possible"
    assert all(a["confidence"] == "inferred" and a["reason"] for a in f.calls()[0]["arguments"])
    assert f.find("return")["confidence"] == "unverified"
    # Reloaded from a slot that a call following the convention leaves alone.
    line = f.find("x19 = *(uint64_t *)(sp + 16);" if arm else "rbx = *(uint64_t *)(rsp);")
    assert line["confidence"] == "inferred" and f"entry value of {saved}, stored at" in line["text"], line

    # Same constant in a saved and in a caller-saved register before the call.
    f = fn["constant"]
    line = f.find(f"{result} = ")
    assert "8" in line["text"] and line["confidence"] == "inferred", f.text
    assert f.find("return")["text"].strip() == "return 8ull;" and f.find("return")["confidence"] == "inferred"
    line = f.find("x1 = " if arm else "rdx = ")
    assert "8" not in line["text"] and line["confidence"] == "unverified", f.text
    assert ("x9" if arm else "r9") in f.calls()[0]["unknownResults"], f.text

    # The address of a local escapes. Its old value must not come back.
    f = fn["local"]
    assert f.find("return")["text"].strip() == f"return {result};" and f.find("return")["confidence"] == "inferred"
    line = f.find("x0 = *(uint32_t *)(sp + 8);" if arm else "rax = *(uint32_t *)(rsp + 8);")
    assert "stored at" not in line["text"] and "storedAt" not in line["stack"], line
    assert f.evidence()[first] == "likely"

    f = fn["target"]
    assert ("__call_indirect(x8)(" if arm else "__call_indirect(rax, 16)(") in f.text, f.text
    assert f.evidence()[second] == "likely" and f.evidence()[first] == "possible"
    # The first call's own arguments cannot be told from untouched registers.
    f = fn["nested"]
    assert f.evidence(0) == {} and f"{first} to " in f.text
    assert f.evidence(1) == ({"x0": "possible"} if arm else {}), f.text
    assert "unchanged since entry" not in [l for l in f.lines if "call" in l][1]["text"]
    # Also read by the null check, or set on one path only: weak evidence.
    assert fn["shared"].evidence() == {first: "possible"}, fn["shared"].text
    assert fn["paths"].evidence() == {first: "possible", second: "possible"}, fn["paths"].text

    f = fn["loop"]
    line = f.find(f"{result} = ")
    assert "7" in line["text"] and line["confidence"] == "inferred", f.text

    # Stack pointer and saved registers stay visible at every return.
    f = fn["wrapper"]
    order = [line["text"].strip() for line in f.lines]
    if arm:
        assert order[-2].startswith("sp = ") and order[-2] == "sp = sp + 32;", f.text
        assert "*(uint64_t *)(sp + 8) = x3;" in f.text and "x29 = *(uint64_t *)(sp + 16);" in f.text and \
            "x30 = *(uint64_t *)(sp + 24);" in f.text, f.text
        assert f.evidence() == {"x0": "possible", "x1": "possible", "x2": "possible", "x3": "likely"}
    else:
        assert "rcx = rbp - 8;" in f.text and "*(uint64_t *)(rbp - 8) = rcx;" in f.text, f.text
        assert "rsp = rsp + 16;" in f.text and "rbp = *(uint64_t *)(rsp);" in f.text
        assert order[-2] == "rsp = rsp + 8;", f.text
        assert f.evidence() == {"rdi": "possible", "rsi": "possible", "rdx": "possible", "rcx": "likely"}
    assert f"{saved} = " in fn["moved"].text, fn["moved"].text

    # Offsets, index scaling, widths and conditions reach the arguments.
    if arm:
        for text in ("*(uint64_t *)(x0 - 16) = x1;", "x0 = x0 - 16;", "x2 = (uint32_t)*(int8_t *)(x0 - 1);",
                     "x3 = *(uint8_t *)(x0);", "x0 = x0 + 1;"):
            assert text in fn["pre"].text, fn["pre"].text
        for text in ("x0 = *(uint64_t *)(x1 + x2 * 8);", "x1 = *(uint64_t *)(x1 + (uint64_t)(int64_t)(int32_t)(x2) * 8);",
                     'x0 = __csinc64(x0, x1, "ne", flags);'):
            assert text in fn["scaled"].text, fn["scaled"].text
        f = fn["vector"]
        assert "v8 = __low64(v8);" in f.text and "v8" not in f.calls()[0]["kept"], f.text
    else:
        for text in ("rax = *(uint64_t *)(rdi + rsi * 8 - 16);", "rax = rax + rsi * 4 - 8;"):
            assert text in fn["scaled"].text, fn["scaled"].text
        assert "rax = rax - 24;" in fn["scaled"].text, fn["scaled"].text
        assert "rax = *(uint8_t *)(rdi + 1);" in fn["high"].text, fn["high"].text
        assert "*(uint8_t *)(rdi - 1) = (uint8_t)(rax >> 8);" in fn["high"].text, fn["high"].text

    # The overwritten constant and the nop are left out, with a reason each.
    kinds = [row["kind"] for row in fn["signs"].body["omitted"]]
    assert kinds == ["dead", "no-effect"], fn["signs"].body["omitted"]
    assert ("x9" if arm else "r9") in fn["signs"].body["omitted"][0]["reason"]
    return len(fn), totals


def code_bytes(tmp, arch, source):
    asm, obj = tmp / "code.s", tmp / "code.o"
    asm.write_text(source)
    run("clang", "-arch", arch, "-c", asm, "-o", obj)
    report = json.loads(run(CLI, obj, "--best-effort"))
    assert not report["relocations"], report["relocations"]
    return bytes.fromhex("".join(i["bytes"] for i in report["instructions"]))


def microsoft(tmp):
    """RDI, RSI and the low half of XMM6 survive. Argument slots are shared."""
    code = code_bytes(tmp, "x86_64", """.intel_syntax noprefix
_start: mov edi,7
 mov r11d,7
 movaps xmm6,xmm1
 movaps xmm1,xmm2
 mov edx,3
 mov ecx,4
 mov r9d,6
 call Lhelper
 lea rax,[rdi+1]
 lea r10,[r11+1]
 movaps xmm0,xmm6
 mov qword ptr [rcx],r10
 ret
Lhelper: ret
""")
    image = bytearray(synthetic_pe(True))
    image[512:512 + len(code)] = code
    section = 152 + 240
    struct.pack_into("<IIII", image, section + 8, len(code), 0x1000, 512, 512)
    (tmp / "in.exe").write_bytes(image)
    found, _ = bodies(json.loads(run(CLI, tmp / "in.exe", "--best-effort")))
    f = Body(next(b for b in found.values() if any("call" in line for line in b["lines"])))
    assert f.body["convention"] == "Microsoft x64", f.body["convention"]
    call = f.calls()[0]
    assert "rdi" in call["kept"] and "xmm6" not in call["kept"], f.text
    assert "r11" in call["unknownResults"] and "rcx" in call["unknownResults"], f.text
    assert "xmm6 = __low128(xmm6);" in f.text, f.text
    assert f.find("return")["text"].strip() == "return 8ull;" and f.find("return")["confidence"] == "inferred"
    assert f.evidence() == {"rcx": "likely", "rdx": "possible", "xmm1": "possible",
                            "r8": "possible", "r9": "likely"}, f.text


def unknown_convention(tmp):
    """A raw image names no platform, so a call keeps nothing."""
    for arch, source, saved in (
            ("arm64", ".p2align 2\n_start: mov x19,#7\n mov x1,#5\n bl Lhelper\n mov x0,x19\n ret\nLhelper: ret\n", "x19"),
            ("x86_64", ".intel_syntax noprefix\n_start: mov ebx,7\n mov esi,5\n call Lhelper\n mov rax,rbx\n ret\nLhelper: ret\n", "rbx")):
        (tmp / "raw.bin").write_bytes(code_bytes(tmp, arch, source))
        found, _ = bodies(json.loads(run(CLI, tmp / "raw.bin", arch, "--best-effort")))
        f = Body(next(b for b in found.values() if any("call" in line for line in b["lines"])))
        call = f.calls()[0]
        assert f.body["convention"] == call["convention"] == "unknown", f.text
        assert not call["arguments"] and not call["kept"] and saved in call["unknownResults"], f.text
        assert "7" not in f.find("return")["text"] and f.find("return")["confidence"] == "unverified", f.text


def open_exit(tmp):
    """Code past the decoded end may read anything, so nothing before it is dead."""
    asm, obj = tmp / "in.s", tmp / "in.o"
    for arch, source, register in (("arm64", ".p2align 2\n_open: rbit x1,x1\n mov x9,#7\n", "x9"),
                                   ("x86_64", ".intel_syntax noprefix\n_open: bswap rsi\n mov r9d,7\n", "r9")):
        asm.write_text(".globl _open\n" + source)
        run("clang", "-arch", arch, "-c", asm, "-o", obj)
        body = bodies(json.loads(run(CLI, obj, "--best-effort")))[0]["open"]
        assert f"{register} = " in Body(body).text and not body["omitted"], body


total = {}
count = 0
with tempfile.TemporaryDirectory(prefix="ghost-best-effort-calls-") as folder:
    tmp = Path(folder)
    for target, arm, source, convention in (
            ("arm64-apple-macos14", True, ARM, "Apple ARM64"),
            ("aarch64-linux-gnu", True, ARM, "standard ARM64"),
            ("x86_64-apple-macos14", False, X86, "System V x86-64"),
            ("x86_64-linux-gnu", False, X86, "System V x86-64")):
        n, _ = check(tmp, target, arm, source, convention)
        count += n
    microsoft(tmp)
    unknown_convention(tmp)
    open_exit(tmp)
# Compiler output, not only hand-written cases. Extra paths can be given.
for path in sys.argv[1:] or [ROOT / "fixtures/joins-arm64.o", ROOT / "fixtures/joins-x64.o",
                             ROOT / "fixtures/branches-fat", CLI]:
    for kind, n in bodies(json.loads(run(CLI, path, "--best-effort")))[1].items():
        total[kind] = total.get(kind, 0) + n
print(f"PASS best-effort calls in {count + 5} functions; compiled inputs account for every instruction: {total}")
