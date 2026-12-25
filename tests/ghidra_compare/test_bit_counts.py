"""Scalar CLZ and the dead-flags BSR/XOR idiom at both widths."""
from pathlib import Path
import subprocess
import tempfile

from compare import Ghost, HERE, QUIET


def check(arch, bits):
    arm = arch == "arm64"
    if arm:
        r = "w0" if bits == 32 else "x0"
        asm = f".globl _count\n_count:\n clz {r}, {r}\n ret\n"
    else:
        dst, src = ("eax", "edi") if bits == 32 else ("rax", "rdi")
        asm = f""".intel_syntax noprefix
.globl _count, _live
_count:
 bsr {dst}, {src}
 xor {dst}, {bits - 1}
 ret
_live:
 bsr {dst}, {src}
 je 1f
 xor {dst}, {bits - 1}
1:
 ret
"""
    with tempfile.TemporaryDirectory() as folder:
        p = Path(folder)
        src, obj, exe = (p / n for n in ("input.s", "input.dylib", "count"))
        src.write_text(asm)
        subprocess.run(["clang", "-arch", arch, "-dynamiclib", src, "-o", obj], check=True)
        tool = Ghost(obj, arch, p)
        names = {f["name"]: a for a, f in tool.functions.items()}
        a = names["_count"]
        assert not tool.unknown(a), tool.text(a)
        if arm:
            line, = (l for l in tool.lines(a) if "__builtin_clz" in l["text"])
            assert line["confidence"] == "unverified", line
        else:
            assert f"__bsr{bits}" in tool.unknown(names["_live"])
            line, = (l for l in tool.lines(a) if "__builtin_trap" in l["text"])
            assert line["confidence"] == "unverified"
        body, = tool.sources(a)
        args = ", 0" * (7 if arm else 5)
        code = f"""
static void stop(int sig) {{ _Exit(42); }}
int main(void) {{
    signal(SIGILL, stop);
    signal(SIGTRAP, stop);
    for (unsigned i = 0; i < {bits}; ++i) {{
        uint64_t n = (1ull << i) | 1ull;
        if (recovered(n{args}) != {bits - 1}u - i) return 1;
    }}
    return recovered({1 << 32 if bits == 32 else 0}ull{args}) != {bits}u;
}}
"""
        subprocess.run(["clang", "-arch", arch, *QUIET, "-I", HERE, "-O1", "-x", "c", "-", "-o", exe],
                       input=body + code, text=True, check=True)
        assert subprocess.run([exe]).returncode == (0 if arm else 42)


if __name__ == "__main__":
    for arch in ("arm64", "x86_64"):
        for bits in (32, 64):
            check(arch, bits)
    print("PASS ARM64 CLZ, x86-64 BSR/XOR, zero inputs and live flags")
