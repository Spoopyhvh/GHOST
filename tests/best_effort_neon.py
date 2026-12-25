"""Compare both halves of ARM64 integer vector transfers with native assembly."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")


def cases():
    for fp, integer in (("s", "w"), ("d", "x")):
        yield f"fmov {fp}0,{integer}1"
        yield f"fmov {integer}1,{fp}0"
        yield f"fmov {fp}0,{fp}1"
        yield f"ldp {fp}0,{fp}1,[x0,#16]\n stp {fp}1,{fp}0,[x0,#32]"
    yield "movi v0.2d,#0xffffffff00000000\n mov x1,v0.d[1]"
    yield "movi d0,#0xff00\n mov v0.h[5],w1\n mov x1,v0.d[1]"
    yield "mov x1,#123\n dup v0.4s,w1\n mov x1,v0.d[1]"
    yield "fmov v0.d[1],x1"
    yield "fmov x1,v0.d[1]"
    for fp in "bhsd":
        yield f"ldr {fp}0,[x0,#16]"
        yield f"str {fp}0,[x0,#32]"
        yield f"ldur {fp}0,[x0,#24]"
        yield f"stur {fp}0,[x0,#32]"
        yield f"ldur {fp}0,[x0,#17]\n stur {fp}0,[x0,#33]"
    for form in ("8b", "16b", "4h", "8h", "2s", "4s", "2d"):
        bits = {"b": 8, "h": 16, "s": 32, "d": 64}[form[-1]]
        source = "x1" if bits == 64 else "w1"
        yield f"dup v0.{form},{source}"
        yield f"dup v0.{form},v1.{form[-1]}[{128 // bits - 1}]"
        if bits < 64:
            yield f"movi v0.{form},#0xf3"
        if bits in (16, 32):
            yield f"movi v0.{form},#0xab,lsl #{bits - 8}"
        if bits == 32:
            yield f"movi v0.{form},#0xc1,msl #8"
            yield f"movi v0.{form},#0x84,msl #16"
    for dest in ("v0.2d", "d0"):
        for value in ("0", "0xff00", "0xff000000000000ff", "0xffffffffffffffff"):
            yield f"movi {dest},#{value}"
    for lane, reg, last in (("b", "w", 15), ("h", "w", 7), ("s", "w", 3), ("d", "x", 1)):
        for index in (0, last):
            yield f"mov v0.{lane}[{index}],{reg}1"
            yield f"mov v0.{lane}[{index}],v0.{lane}[{last-index}]"
            yield f"umov {reg}1,v0.{lane}[{index}]"
            yield f"mov {lane}0,v1.{lane}[{index}]"
    for form in ("8b", "16b"):
        yield f"mov v0.{form},v1.{form}"
        for op in ("and", "bic", "eor", "orr", "orn", "bsl", "bit", "bif"):
            yield f"{op} v0.{form},v1.{form},v2.{form}"


def run(*cmd):
    return subprocess.run(cmd, check=True, stdout=subprocess.PIPE, text=True, timeout=60).stdout


with tempfile.TemporaryDirectory(prefix="ghost-neon-") as folder:
    tmp = Path(folder)
    assembly, obj = tmp / "test.s", tmp / "test.o"
    instructions = list(cases())
    assembly.write_text(".p2align 2\n" + "".join(f""".globl _f{i}
_f{i}:
 ldp q0,q1,[x0]
 ldr q2,[x0,#32]
 {op}
 str q0,[x0]
 mov x0,x1
 ret
""" for i, op in enumerate(instructions)))
    run("clang", "-arch", "arm64", "-c", assembly, "-o", obj)
    functions = json.loads(run(CLI, obj, "--best-effort"))["functions"]
    assert len(functions) == len(instructions)
    body = ["#include <stdint.h>\n#include <string.h>\ntypedef unsigned __int128 vector_t;"]
    calls = []
    for f in functions:
        name = f["name"].lstrip("_")
        rows = f["semantic"]["bestEffort"]["lines"]
        for line in rows:
            assert line["confidence"] == "modeled" and "__" not in line["text"], (name, line)
        body.append(f"extern uint64_t {name}(uint64_t, uint64_t);")
        body.append(f"static uint64_t r_{name}(uint64_t in_x0, uint64_t in_x1) {{")
        body.extend(line["text"] for line in rows)
        body.append("}")
        calls.append(f"if (!check({name},r_{name})) return {int(name[1:])+1};")
    body.append("""
typedef uint64_t (*fn)(uint64_t, uint64_t);
static uint64_t seed = 17;
static uint64_t next(void) { return seed = seed * 6364136223846793005ull + 1; }
static int check(fn cpu, fn rendered) {
    for (int i = 0; i < 512; i++) {
        uint64_t a[6], b[6];
        for (int j = 0; j < 6; j++) a[j] = b[j] = next();
        uint64_t arg = i == 0 ? 0 : i == 1 ? UINT64_MAX : next();
        if (cpu((uint64_t)a,arg) != rendered((uint64_t)b,arg) || memcmp(a,b,sizeof a)) return 0;
    }
    return 1;
}
int main(void) {""")
    main, exe = tmp / "test.c", tmp / "test"
    main.write_text("\n".join(body + calls + ["return 0;}"]))
    run("clang", "-arch", "arm64", "-O1", "-fsanitize=undefined", "-fno-sanitize-recover=all",
        main, obj, "-o", exe)
    done = subprocess.run([exe], timeout=60)
    assert done.returncode == 0, (done.returncode, instructions[done.returncode-1])
    print(f"PASS {len(calls)} ARM64 SIMD instructions, {512*len(calls)} CPU comparisons")
