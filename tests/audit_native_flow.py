"""Execute only source-owned Mach-O fixtures and their reconstructed pure functions."""
import json
import os
from pathlib import Path
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "fixtures/audit_native_flow.c"
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
MASK = (1 << 32) - 1
SAMPLES = (0, 1, 2, 5, 11, 15, 0x80000000, MASK)


def expected(name, a, b):
    if name == "exchange_mix":
        t = a ^ b
        return ((t ^ ((b + t) & MASK)) - 7) & MASK
    if name == "early":
        if a < b:
            return ((a - b) if a else b + 5) & MASK
        return a ^ b
    if name == "exits":
        total = 0
        for i in range(a & 15):
            if i == b:
                break
            total = (total + (i ^ b)) & MASK
            if total == 11:
                return 14
        return total
    assert name == "recursive"
    return (b + sum(i ^ b for i in range(1, a + 1))) & MASK


def run(*args):
    return subprocess.check_output(args, text=True, timeout=25)


def audit(directory, arch, opt):
    obj = directory / "functions.o"
    run("clang", "-arch", arch, "-O" + opt, "-c", SOURCE, "-o", obj)
    functions = {f["name"]: f for f in json.loads(run(CLI, obj))["functions"]}
    rows, implementations, cases = [], [], []
    carriers = {"arm64": {"w0": "a", "w1": "b", "x0": "a", "x1": "b"},
                "x86_64": {"edi": "a", "esi": "b", "rdi": "a", "rsi": "b"}}[arch]
    for name in ("exchange_mix", "early", "exits", "recursive", "alias_pair"):
        model = functions["_" + name]["semantic"]
        row = {"architecture": arch, "optimization": opt, "function": name,
               "status": model["status"], "comparedInputs": 0}
        rows.append(row)
        if model["status"] == "partial":
            assert model["diagnostics"] and not model["lines"]
            row["firstDiagnostic"] = model["diagnostics"][0]["reason"]
            continue
        assert model["status"] == "modeled" and name != "alias_pair", row
        params = model["inputs"]
        args = ",".join(carriers[reg] for reg in params)
        signature = ",".join(f"uint{model['valueBits']}_t in_{reg}" for reg in params) or "void"
        implementations.extend([f"extern uint32_t {name}(uint32_t,uint32_t);",
                                f"static uint32_t lift_{name}({signature}) {{",
                                *[line["text"] for line in model["lines"]], "}"])
        for a in SAMPLES if name != "recursive" else range(8):
            for b in SAMPLES:
                oracle = expected(name, a, b)
                cases.append(f"{{uint32_t a={a}u,b={b}u;"
                             f"if ({name}(a,b)!={oracle}u || lift_{name}({args})!={oracle}u) return 1;}}")
                row["comparedInputs"] += 1
    code = directory / "check.c"
    code.write_text("\n".join(["#include <stdint.h>", *implementations,
                               "int main(void){", *cases, "return 0;", "}"]))
    program = directory / "check"
    run("clang", "-arch", arch, "-O2", code, obj, "-o", program)
    if arch == "arm64" or subprocess.run(["/usr/bin/arch", "-x86_64", "/usr/bin/true"],
                                         capture_output=True).returncode == 0:
        run(program)
    else:
        for row in rows:
            row["comparedInputs"] = 0
            row["executionUnavailable"] = "Rosetta unavailable"
    return rows


with tempfile.TemporaryDirectory() as folder:
    rows = [row for arch in ("arm64", "x86_64") for optimization in ("0", "1", "2")
            for row in audit(Path(folder), arch, optimization)]
required = {(isa, level, "exchange_mix") for isa in ("arm64", "x86_64")
            for level in ("1", "2")} | {("arm64", "1", "recursive")}
modeled = {(r["architecture"], r["optimization"], r["function"])
           for r in rows if r["status"] == "modeled"}
assert required <= modeled, f"Previously verified reconstruction disappeared: {required - modeled}"
assert any(row["comparedInputs"] for row in rows), "No reconstruction executed"
print(json.dumps(rows, indent=2))
