"""Check that vector arguments do not displace integer arguments on x86-64."""
from pathlib import Path
import subprocess
import tempfile

from compare import Ghost, HERE


def test_vector_call():
    ghost = Ghost.__new__(Ghost)
    ghost.arch = "x86_64"
    call = ghost.call("rax = __call(rdi, rsi, rdx, rcx, r8, r9, xmm0, *(uint64_t *)(rsp), *(uint64_t *)(rsp + 8));")
    call = call.replace("__call<()>", "((uint64_t(*)())callee)")
    source = f"""
#include "ghost_prelude.h"
typedef unsigned long long lanes __attribute__((vector_size(16)));
__attribute__((noinline))
uint64_t callee(uint64_t a, uint64_t b, uint64_t c, uint64_t d, uint64_t e, uint64_t f,
                lanes x, uint64_t g, uint64_t h) {{
    return x[0] == 23 && x[1] == 29 && g == 31 && h == 37;
}}
int main(void) {{
    uint64_t slots[] = {{31, 37}}, rsp = (uint64_t)slots, rax;
    uint64_t rdi=1, rsi=2, rdx=3, rcx=4, r8=5, r9=6;
    vector_t xmm0 = ((vector_t)29 << 64) | 23;
    {call}
    return rax != 1;
}}
"""
    with tempfile.TemporaryDirectory() as folder:
        exe = Path(folder) / "call"
        subprocess.run(["clang", "-arch", "x86_64", "-std=c11", "-Wno-deprecated-non-prototype",
                        "-I", HERE, "-x", "c", "-", "-o", exe], input=source, text=True, check=True)
        subprocess.run([exe], check=True)


if __name__ == "__main__":
    test_vector_call()
