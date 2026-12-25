"""Check the native adapter with sparse SIMD inputs and two live return registers."""
import subprocess
import tempfile
from pathlib import Path

from compare import CARRIERS, ENTRY, Ghost, HERE, QUIET, SIMD, SIMD_TYPE


def test_vector_abi():
    for arch in ("arm64", "x86_64"):
        ghost = Ghost.__new__(Ghost)
        ghost.arch = arch
        ghost.functions = {0: {"semantic": {}}}
        first, _, third = SIMD[arch][:3]
        arg = CARRIERS[arch][0]
        result = "x0" if arch == "arm64" else "rax"
        lines = [f"vector_t {first};", f"vector_t {third} = in_{third};",
                 f"uint64_t {result} = in_{arg} + 2;", f"{first} = {third} ^ 1;", f"return {result};"]
        ghost.lines = lambda _: [{"ir": "test", "text": line} for line in lines]
        source = ghost.sources(0)[0]
        # A scalar call may also overwrite the vector return register.
        # Never restore a stale pre-call value at the wrapper's exit.
        lines.insert(-1, f"{result} = __call(); /* {'bl' if arch == 'arm64' else 'call'} 0x1000; */")
        assert "__asm__" not in ghost.sources(0)[0]
        lines.insert(-1, f"{first} = 0; memcpy(&{first}, (void *){arg}, 8);")
        assert "__asm__" in ghost.sources(0)[0]
        lines.insert(-1, "block_2:")
        assert "__asm__" not in ghost.sources(0)[0]
        # Read both physical registers in the caller. No C prototype needs to
        # guess which result the original function advertised.
        wrapper = """
.globl _bridge
.p2align 2
_bridge:
""" + ("""
 stp x1, x30, [sp, #-16]!
 bl _recovered_entry
 ldp x1, x30, [sp], #16
 str q0, [x1]
 ret
""" if arch == "arm64" else """
 pushq %rsi
 callq _recovered_entry
 popq %rsi
 movdqu %xmm0, (%rsi)
 retq
""")
        # A sparse vector call should reach the third register even if the
        # first two are absent. Also check the Apple variadic stack boundary.
        stack = ", *(uint64_t *)(sp)" if arch == "arm64" else ""
        call = ghost.call(f"result = __call({arg}, {third}{stack});")
        call = call.replace("__call<", "((uint64_t(*)").replace(">(", ")callee)(")
        source += f"""
#include <stdarg.h>
typedef {SIMD_TYPE} lanes;
extern uint64_t bridge(uint64_t, lanes *, lanes, lanes, lanes);
__attribute__((noinline)) uint64_t callee(uint64_t x, lanes a, lanes b, lanes c, ...) {{
    if (x != 23 || c[0] != 41 || c[1] != 57) return 0;
#ifdef __arm64__
    va_list args;
    va_start(args, c);
    uint64_t value = va_arg(args, uint64_t);
    va_end(args);
    if (value != 99) return 0;
#endif
    return 1;
}}
int main(void) {{
    lanes out, wanted = {{41, 57}}, zero = {{0, 0}};
    if (bridge(23, &out, zero, zero, wanted) != 25 || out[0] != 40 || out[1] != 57) return 1;
    uint64_t slot = 99, sp = (uint64_t)&slot, result, {arg} = 23;
    vector_t {third} = (vector_t)wanted;
    {call}
    return result != 1;
}}
"""
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            (path / "test.c").write_text(source)
            (path / "entry.s").write_text(wrapper + ENTRY[arch])
            subprocess.run(["clang", "-arch", arch, "-O1", *QUIET, "-I", HERE, path / "test.c",
                            path / "entry.s", "-o", path / "test"], check=True)
            subprocess.run([path / "test"], check=True)


if __name__ == "__main__":
    test_vector_abi()
