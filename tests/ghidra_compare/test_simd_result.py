"""A sole SIMD call result lives in v0 or xmm0, even when only its low bits are used."""
from pathlib import Path
import subprocess
import tempfile

from compare import CARRIERS, Ghost, HERE, QUIET, SIMD, SIMD_TYPE


def check(arch, folder):
    arm = arch == "arm64"
    ghost = Ghost.__new__(Ghost)
    ghost.arch = arch
    ghost.functions = {0: {"semantic": {}}}
    arg, target = CARRIERS[arch][:2]
    reg = SIMD[arch][0]
    # Return the supplied bits in the SIMD register and poison the integer
    # return register. No floating-point operation or source type is needed.
    asm = ".globl _emit\n.p2align 2\n_emit:\n" + (
        "ldr q0, [x0]\nmov x0, #19\nret\n" if arm else
        "movdqu (%rdi), %xmm0\nmovq $19, %rax\nretq\n")
    (folder / "emit.s").write_text(asm)
    for direct in (True, False):
        op = "bl" if arm else "call"
        call = (f"__call({arg}); /* {op} 0x1234; */" if direct
                else f"__call_indirect({target})({arg});")
        lines = [f"uint64_t {arg} = in_{arg};", f"uint64_t {target} = in_{target};",
                 f"vector_t {reg};", f"{reg} = {call}",
                 f"return (uint64_t){reg} ^ (uint64_t)({reg} >> 64);"]
        ghost.lines = lambda _: [{"ir": "test", "text": line} for line in lines]
        main = """
int main(void) {
    uint64_t bits[] = {0xc054c00000000000ull, 0};
    for (unsigned i = 0; i < 2; i++) {
        uint64_t result = recovered((uint64_t)bits, (uint64_t)emit, FILL);
        if (result != (bits[0] ^ bits[1])) return 1;
        bits[1] = 0x9876543210abcdefull;
    }
    return 0;
}
""".replace("FILL", ", ".join(["0"] * (len(CARRIERS[arch]) - 2)))
        # A damaged result must still compile and produce a mismatch.
        for expected in (0, 1):
            if expected:
                lines.insert(-1, f"{reg} = {reg} ^ 1;")
            body = ghost.sources(0)[0].replace("0x1234ull", "emit")
            declaration = f"extern {SIMD_TYPE} emit(unsigned long long);\n"
            (folder / "caller.c").write_text(declaration + body + main)
            exe = folder / "caller"
            subprocess.run(["clang", "-arch", arch, "-O1", *QUIET, "-I", HERE,
                            folder / "caller.c", folder / "emit.s", "-o", exe], check=True)
            assert subprocess.run([exe]).returncode == expected, (arch, direct, expected)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        for arch in ("arm64", "x86_64"):
            check(arch, Path(directory))
    print("PASS direct and indirect SIMD call results and damaged-output controls")
