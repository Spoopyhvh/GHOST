"""Held-out machine, reconstruction, and mathematical oracles for Ascension."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
cli = os.environ.get("GHOST_TEST_CLI", root / "dist/GhostCLI")
fixture = root / "fixtures/holdout/native_flags_and_bytes.S"
samples = [0, 1, 127, 128, 255, (1 << 32) - 1, 1 << 32,
           1 << 44, (1 << 63) - 1, 1 << 63, (1 << 64) - 1]
low = (1 << 32) - 1
mask = (1 << 64) - 1
names = ["carry", "signed", "mixed_flags", "register_byte",
         "stack_phi", "splice", "splice_changed"]


def run(*args):
    return subprocess.check_output(args, text=True, timeout=25)


def expected(name, arm, a, b, c):
    if name == "carry":
        sum_ = (a + b) & mask
        return sum_ ^ a if a + b > mask else sum_
    if name == "signed":
        def signed(x):
            return x - (1 << 64) if x >> 63 else x
        return a if signed(a) + signed(b) < 0 else b
    if name == "mixed_flags":
        return a if (a & low) > (b & low) else b
    if name == "register_byte":
        return (a if (b >> 44) & 1 else a | 255) if arm else (a & ~255) | 128 | int(a < b)
    if name == "stack_phi":
        return (a & low) | ((b & low) << 32) if c & low else a
    if name == "splice_changed":
        return (a & ~low) | (b & low)
    assert name == "splice"
    return (a & low) | ((b & low) << 32)


def evaluate(directory, arch):
    arm = arch == "arm64"
    obj = directory / "functions.o"
    run("clang", "-arch", arch, "-c", fixture, "-o", obj)
    report = json.loads(run(cli, obj))
    functions = {f["name"]: f["semantic"] for f in report["functions"]}
    uninitialized = functions["_held_uninitialized"]
    assert uninitialized["status"] == "partial" and not uninitialized["lines"]
    load = next(op["address"] for op in uninitialized["ir"] if op["op"] == "assemble.bytes")
    assert any("initialization" in row["reason"] and row["address"] == load
               for row in uninitialized["diagnostics"])
    program = ["#include <stdint.h>", "#include <stdio.h>"]
    tests = []
    carriers = dict(zip(["x0", "x1", "x2", "w0", "w1", "w2"] if arm else
                        ["rdi", "rsi", "rdx", "edi", "esi", "edx"], "abcabc"))
    modeled = []
    for name in names:
        name = "held_" + name
        model = functions["_" + name]
        assert model["status"] == "modeled", (arch, name, model["diagnostics"])
        if name.endswith("stack_phi"):
            assert model["memoryModel"] == "local-byte-ssa"
            assert any(s["op"] == "phi" and s["register"].startswith("stack_byte_")
                       for s in model["ssa"])
        assert all(i["address"] for i in model["ir"] if "memoryAccess" in i)
        prototype = ",".join(f"uint{model['valueBits']}_t in_{reg}" for reg in model["inputs"])
        args = ",".join(carriers[reg] for reg in model["inputs"])
        program.extend([f"extern uint64_t {name}(uint64_t,uint64_t,uint64_t);",
                        f"static uint64_t lift_{name}({prototype}) {{",
                        *[r["text"] for r in model["lines"]], "}"])
        count = 0
        for a in samples:
            for b in samples:
                for c in (0, 1, 1 << 32) if name.endswith("stack_phi") else (0,):
                    oracle = expected(name[5:], arm, a, b, c)
                    tests.append(f"{{uint64_t a={a}ull,b={b}ull,c={c}ull;"
                                 f"if ({name}(a,b,c)!={oracle}ull || lift_{name}({args})!={oracle}ull)"
                                 f"{{puts(\"{name} {a} {b} {c}\");return 1;}}}}")
                    count += 1
        modeled.append({"name": name, "comparisons": count})
    c = directory / "test.c"
    executable = directory / "check"
    c.write_text("\n".join(program + ["int main(void){", *tests, "return 0;", "}"]))
    run("clang", "-arch", arch, "-O1", "-fsanitize=undefined", c, obj, "-o", executable)
    run(executable)
    return {"architecture": arch, "modeled": modeled, "uninitializedRefused": True}


with tempfile.TemporaryDirectory() as path:
    rows = [evaluate(Path(path), arch) for arch in ("arm64", "x86_64")]
print(json.dumps(rows, indent=2))
