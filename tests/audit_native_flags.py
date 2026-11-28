"""Compare selected widths and live predicates with original machine code."""
import json
import os
from pathlib import Path
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
FIXTURE = ROOT / "fixtures/audit_native_flags.S"
SAMPLES = [0, 1, 2, 7, 1 << 31, (1 << 32) - 1, 1 << 32, (1 << 32) + 1, 1 << 63, (1 << 64) - 1]


def run(*args):
    return subprocess.check_output(args, text=True, timeout=20)


def check(directory, arch):
    obj = directory / "functions.o"
    run("clang", "-arch", arch, "-c", FIXTURE, "-o", obj)
    image = json.loads(run(CLI, obj))
    functions = {f["name"]: f["semantic"] for f in image["functions"]}
    partial = ["_audit_unsupported"]
    if arch == "x86_64":
        partial.append("_audit_flag_clobber")
    for name in partial:
        sem = functions[name]
        assert sem["status"] == "partial" and sem["diagnostics"] and not sem["lines"], (name, sem)
    supported = {"audit_mix": "((uint32_t)x | UINT32_C(0x80000000)) >> 3"}
    if arch == "arm64":
        supported["audit_shifted_add"] = "x + y * UINT64_C(8)"
        supported["audit_flag_clobber"] = "x == 1 ? 7 : x - UINT64_C(1)"
        supported["audit_conditional_write"] = "((x ^ (UINT64_C(1)<<63)) < (y ^ (UINT64_C(1)<<63))) ? x : y"
    else:
        supported["audit_conditional_write"] = "(x & ~UINT64_C(255)) | (x < y)"
    if arch == "x86_64":
        supported["audit_zero_shift"] = "(uint32_t)x == 0 ? 7 : x - UINT64_C(1)"
    result = {"architecture": arch, "correctPartial": partial, "unexpectedPartial": [],
              "machineAndReconstructionComparisons": 0}
    harness = ["#include <stdint.h>"]
    checks = []
    for name, expected in supported.items():
        sem = functions["_" + name]
        if sem["status"] != "modeled":
            result["unexpectedPartial"].append({"function": name, "diagnostics": sem["diagnostics"]})
            continue
        signature = ",".join("uint64_t in_" + r for r in sem["inputs"])
        carriers = {"x0": "x", "x1": "y", "rdi": "x", "rsi": "y"}
        args = ",".join(carriers[r] for r in sem["inputs"])
        harness.extend([f"extern uint64_t {name}(uint64_t,uint64_t);",
                        f"static uint64_t lifted_{name}({signature}) {{",
                        *[row["text"] for row in sem["lines"]], "}"])
        checks.append(f"if (lifted_{name}({args}) != ({expected}) || {name}(x,y) != ({expected})) return 1;")
    harness.extend(["int main(void) {",
                    "  uint64_t samples[] = {" + ", ".join(str(x) + "ULL" for x in SAMPLES) + "};",
                    "  for (unsigned i = 0; i < sizeof(samples)/sizeof(samples[0]); ++i) {",
                    "    uint64_t x = samples[i], y = samples[sizeof(samples)/sizeof(samples[0])-1-i];", *checks, "  }", "  return 0;", "}"])
    code = directory / "check.c"
    code.write_text("\n".join(harness))
    oracle = directory / "test"
    run("clang", "-arch", arch, "-O2", code, obj, "-o", oracle)
    if arch == "arm64" or subprocess.run(["/usr/bin/arch", "-x86_64", "/usr/bin/true"],
                                         capture_output=True).returncode == 0:
        run(oracle)
        result["machineAndReconstructionComparisons"] = len(checks) * len(SAMPLES)
    else:
        result["executionUnavailable"] = "Rosetta is unavailable"
    return result


with tempfile.TemporaryDirectory() as temp:
    results = [check(Path(temp), arch) for arch in ("arm64", "x86_64")]
print(json.dumps(results, indent=2))
raise SystemExit(any(row["unexpectedPartial"] for row in results))
