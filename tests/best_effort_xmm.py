"""Compare legacy SSE bit operations, lanes and scalar transfers with the CPU."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")


def run(*args):
    return subprocess.run(args, check=True, text=True, stdout=subprocess.PIPE, timeout=120).stdout


def bodies():
    for op in ("andps andpd pand andnps andnpd pandn orps orpd por xorps xorpd pxor "
               "paddq paddd psubq psubd pcmpeqd pcmpeqq pminud pmaxud psubusw packusdw "
               "punpckldq unpcklps unpckhpd").split():
        yield f"{op} xmm0,xmm1"
        yield f"{op} xmm0,[rdi+16]"
    for op in ("movd", "movq", "movsd", "movss"):
        yield f"{op} xmm0,[rdi+3]"
        yield f"{op} [rdi+39],xmm0"
    for op in ("movq", "movss", "movsd"):
        yield f"{op} xmm0,xmm1"
    for op, reg in (("movd", "eax"), ("movq", "rax")):
        yield f"{op} {reg},xmm0"
        yield f"mov rax,[rdi+16]\n {op} xmm0,{reg}"
    for imm in (0, 1, 8, 15, 16, 17, 31, 32, 63, 64, 128, 255):
        for op in ("psllq", "psrlq"):
            yield f"{op} xmm0,{imm}"
        for op in ("palignr", "pshufd"):
            yield f"{op} xmm0,xmm1,{imm}"
        yield f"pextrq rax,xmm0,{imm}"
    yield "pshufd xmm0,[rdi+16],0x50"
    yield "palignr xmm0,[rdi+16],8"
    yield "pmovzxwd xmm0,[rdi+3]"
    yield "pmovzxwd xmm0,xmm1"
    yield "pcmpeqd xmm0,xmm0"
    yield "xorps xmm0,xmm0\n pcmpeqq xmm0,xmm0"
    yield "mov eax,1234\n movd xmm0,eax\n pshufd xmm0,xmm0,0"
    yield "mov eax,1234\n movd xmm0,eax\n paddd xmm0,xmm0\n movd eax,xmm0"


CHECK = """
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef unsigned __int128 vector_t;
typedef uint64_t fn(uint64_t);
static uint64_t seed = 1234567;
static int check(const char *name, fn *native, fn *printed) {
    _Alignas(16) uint64_t a[8], b[8];
    for (int i = 0; i < 1000; ++i) {
        for (int j = 0; j < 8; ++j) {
            seed = seed * 6364136223846793005ull + 1;
            a[j] = i == 0 ? 0 : i == 1 ? UINT64_MAX : i == 2 ? 0x80000000ffffull :
                   i % 3 ? seed : seed & 0xffff0000ffffull;
        }
        memcpy(b, a, sizeof a);
        if (native((uint64_t)a) != printed((uint64_t)b) || memcmp(a, b, sizeof a)) {
            printf("mismatch %s at %d\\n", name, i);
            return 1;
        }
    }
    return 0;
}
"""


def test_xmm():
    cases = {f"case{i}": body for i, body in enumerate(bodies())}
    with tempfile.TemporaryDirectory(prefix="ghost-xmm-") as folder:
        tmp = Path(folder)
        asm, obj, src, exe = (tmp / name for name in ("test.s", "test.o", "test.c", "test"))
        asm.write_text(".intel_syntax noprefix\n" + "".join(
            f".globl _{name}\n_{name}:\n mov rax,-1\n movups xmm0,[rdi]\n movups xmm1,[rdi+16]\n"
            f" {body}\n movups [rdi+48],xmm0\n ret\n" for name, body in cases.items()))
        run("clang", "-arch", "x86_64", "-c", asm, "-o", obj)
        report = json.loads(run(CLI, obj, "auto", "0", "65536", "--best-effort"))
        functions, calls = [CHECK], []
        for f in report["functions"]:
            name = f["name"][1:]
            body = []
            for line in f["semantic"]["bestEffort"]["lines"]:
                text = line["text"]
                assert line["confidence"] == "modeled" and "__" not in text, (cases[name], text)
                body.append(text)
            functions.append(f"extern fn {name};\nstatic uint64_t r_{name}(uint64_t in_rdi) {{\n" +
                             "\n".join(body) + "\n}")
            calls.append(f'bad += check("{name}", {name}, r_{name});')
        assert len(calls) == len(cases)
        src.write_text("\n".join(functions) + "\nint main(void) { int bad = 0;\n" + "\n".join(calls) + "\nreturn bad; }")
        run("clang", "-arch", "x86_64", "-O1", "-fno-strict-aliasing", "-fsanitize=undefined",
            "-fno-sanitize=alignment", "-fno-sanitize-recover=all", src, obj, "-o", exe)
        try:
            run(exe)
        except subprocess.CalledProcessError as e:
            raise AssertionError(e.stdout) from e
        print(f"PASS x86-64 XMM operations against CPU, {len(calls)} functions x 1000 runs")


if __name__ == "__main__":
    test_xmm()
