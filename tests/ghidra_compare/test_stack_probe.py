"""An indirect Darwin stack probe uses x9 and leaves live arguments intact."""
from pathlib import Path
import tempfile

import compare as c
from fresh_native import original


def check(work):
    lib = work / "frame"
    lib.mkdir()
    (lib / "cases.c").write_text("""
#include <stdint.h>
uint64_t frame(uint64_t a, uint64_t b, uint64_t c) {
    volatile unsigned char buf[6000];
    buf[0] = (unsigned char)a;
    buf[5999] = (unsigned char)b;
    return buf[0] + 7*buf[5999] + c;
}
typedef unsigned long long lanes __attribute__((vector_size(16)));
uint64_t mixed(uint64_t a, uint64_t b, lanes c, lanes d) {
    volatile unsigned char buf[6000];
    buf[0] = (unsigned char)a;
    buf[5999] = (unsigned char)b;
    return buf[0] + 7*buf[5999] + c[0] + 3*c[1] + 5*d[0] + 11*d[1];
}
""")
    harness = work / "exercise.c"
    harness.write_text("""
#include "harness.h"
extern uint64_t frame(uint64_t, uint64_t, uint64_t);
typedef unsigned long long lanes __attribute__((vector_size(16)));
extern uint64_t mixed(uint64_t, uint64_t, lanes, lanes);
static void workload(void) {
    for (unsigned i = 0; i < 128; ++i)
        SHOW("frame", frame(i, i * 13, i + 17));
    for (unsigned i = 0; i < 128; ++i) {
        lanes c = {i + 2, 5*i}, d = {7*i, i + 19};
        SHOW("mixed", mixed(i, i * 13, c, d));
    }
}
""")
    arch = "arm64"
    c.SOURCES["frame"] = (None, None, None, ["cases"], ["-I", str(c.HERE), "-fstack-protector-all"])
    p = c.build(work, work, "frame", arch, "O0", workload_source=harness)
    spawn = work / "spawn"
    c.need(c.run("clang", "-O1", c.HERE / "spawn.c", "-o", spawn))
    (p / "entry.s").write_text(c.ENTRY[arch])
    c.need(c.run("clang", "-arch", arch, "-c", p / "entry.s", "-o", p / "entry.o"))
    symbols = c.truth_symbols(p)
    a, slot = symbols["_frame"], hex(symbols["_harness_slot"])
    expected = original(spawn, p)
    tool = c.Ghost(p / "program", arch, work)
    program = c.patched(p, c.truth(p), symbols, a, arch)

    def attempt():
        return c.attempt(tool, spawn, p, program, slot, a, arch, expected)

    lines = tool.lines(a)
    i = next(i for i, row in enumerate(lines) if "__call_indirect(x16)" in row["text"])
    assert lines[i]["confidence"] == "unverified"
    result = attempt()
    assert result["matched"], result

    # The probe must not replace a wrong argument with its original value.
    arg = next(row for row in lines if "x1 = in_x1;" in row["text"])
    saved = arg["text"]
    arg["text"] = saved.replace("in_x1;", "in_x1 ^ 1ull;")
    wrong = attempt()
    assert wrong.get("why") == "different output", wrong
    arg["text"] = saved

    # The frame allocation must corroborate the size. Changing the target
    # must also fail, even if the binary still imports the expected helper.
    size = lines[i-3]
    saved = size["text"]
    size["text"] = "x9 = (uint32_t)(8192u);"
    assert "#error" in tool.sources(a)[0]
    size["text"] = saved
    offset = "" if "x16 + " in lines[i-1]["text"] else " + 8"
    lines[i-1]["text"] = f"x16 = *(uint64_t *)(x16{offset});"
    bad = attempt()
    assert bad.get("why") == "stopped by signal05", bad  # ghost_trap on ARM64

    # The helper preserves vector arguments as well as integer arguments.
    a = symbols["_mixed"]
    program = c.patched(p, c.truth(p), symbols, a, arch)
    lines = tool.lines(a)
    call = next(row for row in lines if "__call_indirect(x16)" in row["text"])
    regs = call["call"]["unknownResults"]
    assert {"x0", "x1", "v0", "v1"} <= set(regs), regs
    result = attempt()
    assert result["matched"], result
    for reg, shift in (("v0", 0), ("v1", 64)):
        arg = next(row for row in lines if f"{reg} = in_{reg};" in row["text"])
        saved = arg["text"]
        arg["text"] = saved.replace(";", f" ^ ((vector_t)1 << {shift});")
        wrong = attempt()
        assert wrong.get("why") == "different output", wrong
        arg["text"] = saved
    # An incomplete bank must not silently lose a register.
    regs[regs.index("v1")] = "v2"
    call["text"] = call["text"].replace("v1", "v2")
    assert "#error unsupported stack probe operands" in tool.sources(a)[0]


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        check(Path(tmp))
    print("PASS indirect Darwin probe, changed argument, inconsistent frame and wrong target")
