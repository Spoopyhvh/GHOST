"""A SIMD result after a call must reach the return on every path through an if."""
import subprocess
import tempfile
from pathlib import Path

from compare import CARRIERS, Ghost, HERE, QUIET, SIMD, SIMD_TYPE


def test_vector_join():
    for arch in ("arm64", "x86_64"):
        ghost = Ghost.__new__(Ghost)
        ghost.arch = arch
        ghost.functions = {0: {"semantic": {}}}
        arg, target = CARRIERS[arch][:2]
        reg = SIMD[arch][0]
        result = "x0" if arch == "arm64" else "rax"
        call = f"{result} = __call_indirect({target})({arg});"
        store = f"{reg} = 0; memcpy(&{reg}, (void *){result}, 8);"
        branch = f"if ({result} != 0) {{"

        def source(*rows):
            lines = [f"vector_t {reg} = in_{reg};", f"uint64_t {arg} = in_{arg};",
                     f"uint64_t {target} = in_{target};"]
            if result != arg:
                lines.append(f"uint64_t {result};")
            lines.extend([call, *rows, f"return {result};"])
            ghost.lines = lambda _: [{"ir": "test", "text": line} for line in lines]
            return ghost.sources(0)[0]

        # Neither a conditional definition nor a conditional clobber proves
        # that the register is fresh at the join.
        init = f"{reg} = 0ull;"
        assert "__asm__" not in source(branch, store, "}")
        assert "__asm__" not in source(init, branch, call, "}")
        assert "__asm__" not in source(init, branch, "block_2:", "}")
        good = source(init, branch, f"if (*(uint64_t *){result} == 41) {{", store, "}", "}")
        assert "__asm__" in good
        bridge = ("""
 stp x2, x30, [sp, #-16]!
 bl _recovered
 ldp x2, x30, [sp], #16
 str q0, [x2]
 ret
""" if arch == "arm64" else """
 pushq %rdx
 callq _recovered
 popq %rdx
 movdqu %xmm0, (%rdx)
 retq
""")
        caller = f"""
typedef {SIMD_TYPE} lanes;
extern uint64_t bridge(uint64_t, uint64_t (*)(uint64_t), lanes *, lanes);
static uint64_t identity(uint64_t value) {{ return value; }}
int main(void) {{
    lanes out, poison = {{17, 31}};
    uint64_t a = 41, b = 67;
    uint64_t inputs[] = {{0, (uint64_t)&a, (uint64_t)&b}};
    for (int i = 0; i < 3; ++i) {{
        if (bridge(inputs[i], identity, &out, poison) != inputs[i]) return 2;
        if (out[0] != (i == 1 ? 41 : 0) || out[1] != 0) return 1;
    }}
    return 0;
}}
"""
        with tempfile.TemporaryDirectory() as folder:
            p = Path(folder)
            (p / "bridge.s").write_text(".globl _bridge\n.p2align 2\n_bridge:\n" + bridge)
            # A wrong conditional value must still be observed by the caller.
            for body, expected in ((good, 0), (good.replace(store, f"{reg} = 99ull;"), 1)):
                (p / "test.c").write_text(body + caller)
                subprocess.run(["clang", "-arch", arch, "-O1", *QUIET, "-I", HERE, p / "test.c",
                                p / "bridge.s", "-o", p / "test"], check=True)
                assert subprocess.run([p / "test"]).returncode == expected


if __name__ == "__main__":
    test_vector_join()
