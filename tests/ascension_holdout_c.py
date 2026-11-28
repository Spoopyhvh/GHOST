"""Check compiler-produced functions against independent formulas and rebuilt GHOST C."""
from hashlib import sha256
import json
import os
from pathlib import Path
import random
import struct
import subprocess
import tempfile

from titan_failure_record import preserve


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "fixtures/holdout/native_mixed_control.c"
CLI = Path(os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")).resolve()
CLANG = "/usr/bin/clang"
NAMES = ("tide64", "narrow_score", "choose_gap", "weave_rows", "lane_read", "float_pair", "apply_nested")
MASK = (1 << 64) - 1
M32 = (1 << 32) - 1
BOUNDARY = (0, 1, 2, 3, 5, 7, 255, 256, 0xffff, 0x10000, 1 << 31, 1 << 32, 1 << 63, MASK - 1, MASK)


def vectors():
    rng = random.Random(0x48DB71)
    return [(a, b) for a in BOUNDARY for b in BOUNDARY] + [
        (rng.getrandbits(64), rng.getrandbits(64)) for _ in range(64)]


def oracle(name, a, b):
    if name == "tide64":
        v = (a + (b ^ 113)) & MASK
        return ((v ^ (v // 32)) - b) & MASK
    if name == "narrow_score":
        lane = (a + b) % 65536
        return lane * 13 + ((lane ^ (lane // 512)) % 256)
    if name == "choose_gap":
        gap = abs(a - b)
        if a < b:
            return (gap + 3 * (gap % 2)) & MASK
        return gap ^ 5 if gap else 0
    if name == "weave_rows":
        result = b
        for row in range(a % 8):
            increments = [(row + 1) * (col + 2) for col in range(row + 1)
                          if (row ^ col) % 4 != b % 4]
            for step in increments:
                result = (result + step) & MASK
                if result % 16 == 1:
                    break
            if result % 8 == 5:
                return result ^ row
        return result
    if name == "lane_read":
        cells = (a & M32, b & M32, (~a) & M32, (b >> 11) & M32)
        return cells[b % 4] + cells[(b + 1) % 4]
    if name == "float_pair":
        # Both arguments are small dyadic fractions, exactly representable.
        value = ((a % 65536) - 32768) / 8 - ((b % 256) - 128) * 5 / 8
        return struct.unpack("<Q", struct.pack("<d", value))[0]
    assert name == "apply_nested"
    once = (b + (b ^ 9)) & MASK
    return (once + (once ^ 9) + (b ^ 7)) & MASK


PREFIX = """
#include <stdint.h>
#include <stdio.h>
#include <inttypes.h>
#include <string.h>
extern uint64_t tide64(uint64_t, uint64_t);
extern uint64_t narrow_score(uint64_t, uint64_t);
extern uint64_t choose_gap(uint64_t, uint64_t);
extern uint64_t weave_rows(uint64_t, uint64_t);
extern uint64_t lane_read(const uint32_t *, uint64_t);
extern double float_pair(double, double);
extern uint64_t apply_nested(uint64_t (*)(uint64_t), uint64_t);
static uint64_t helper(uint64_t v) { return v + (v ^ 9); }
static uint64_t bits(double d) { uint64_t v; memcpy(&v, &d, sizeof(v)); return v; }
"""
MAIN = """
int main(void) {
    uint64_t a, b;
    while (scanf("%" SCNx64 " %" SCNx64, &a, &b) == 2) {
        uint32_t table[] = {(uint32_t)a, (uint32_t)b, (uint32_t)(~a), (uint32_t)(b >> 11)};
        double fa = ((int)(a & 65535) - 32768) * .25, fb = ((int)(b & 255) - 128) * .5;
"""
ORIGINAL = {"lane_read": "lane_read(table, b)", "float_pair": "bits(float_pair(fa, fb))",
            "apply_nested": "apply_nested(helper, b)"}


def check_variant(directory, image, arch, opt, name, fn, samples):
    model = fn["semantic"]
    row = {"architecture": arch, "optimization": opt, "name": name,
           "instructionSHA256": fn["sha256"], "address": fn["address"], "modelStatus": model["status"],
           "originalComparisons": 0, "reconstructionComparisons": 0}
    source = directory / "check.c"
    binary = directory / "check"
    code = [PREFIX]
    modeled = model["status"] == "modeled"
    if modeled:
        assert model["lines"], (name, model)
        parameters = [f"uint{model['valueBits']}_t in_{reg}" for reg in model["inputs"]]
        code.append(f"static uint{model['valueBits']}_t lifted({', '.join(parameters) or 'void'}) {{")
        code.extend(line["text"] for line in model["lines"])
        code.append("}")
    else:
        assert model["status"] == "partial" and model["diagnostics"] and not model["lines"], model
        row["diagnostics"] = model["diagnostics"][:3]
    code.append(MAIN)
    original = ORIGINAL.get(name, name + "(a, b)")
    code.append(f'printf("%016" PRIx64, (uint64_t)({original}));')
    if modeled:
        first = {"lane_read": "(uintptr_t)table", "apply_nested": "(uintptr_t)helper"}.get(name, "a")
        args = {"x0": first, "w0": first, "rdi": first, "edi": first, "x1": "b",
                "w1": "b", "rsi": "b", "esi": "b", "d0": "bits(fa)", "d1": "bits(fb)",
                "xmm0": "bits(fa)", "xmm1": "bits(fb)"}
        call = ", ".join(args[x] for x in model["inputs"])
        code.append(f'printf(" %016" PRIx64, (uint64_t)lifted({call}));')
    code.append('putchar(10); fflush(stdout); } return 0; }')
    source.write_text("\n".join(code))
    build = subprocess.run([CLANG, "-arch", arch, "-O1", "-fsanitize=undefined",
                            "-fsanitize-trap=undefined", source, image, "-o", binary],
                           capture_output=True, text=True, timeout=30)
    if build.returncode:
        row.update(classification="compile-failure", compilerError=build.stderr[:2048])
        return row
    data = "\n".join(f"{a:x} {b:x}" for a, b in samples) + "\n"
    try:
        result = subprocess.run([binary], input=data, text=True, capture_output=True, timeout=10)
    except subprocess.TimeoutExpired as timeout:
        response = (timeout.stdout or b"").decode().splitlines()
        row.update(classification="execution-timeout", finished=len(response), firstUnfinished=samples[len(response)])
        return row
    for (a, b), raw in zip(samples, result.stdout.splitlines()):
        values = [int(v, 16) for v in raw.split()]
        expected = oracle(name, a, b)
        if not values or values[0] != expected:
            row.update(classification="oracle-disagreement", inputs=[a, b], actual=values, expected=expected)
            return row
        row["originalComparisons"] += 1
        if modeled:
            if len(values) != 2 or values[1] != expected:
                row.update(classification="incorrect", inputs=[a, b], original=values[0],
                           reconstructed=values[1] if len(values) > 1 else None, expected=expected,
                           reconstruction=model["lines"])
                return row
            row["reconstructionComparisons"] += 1
    if result.returncode or len(result.stdout.splitlines()) != len(samples):
        row.update(classification="execution-failure", exitCode=result.returncode, stderr=result.stderr[:1024])
    else:
        row["classification"] = "correct-on-test-domain" if modeled else "partial"
    return row


def main():
    samples = vectors()
    rows = []
    revisions = set()
    with tempfile.TemporaryDirectory(prefix="ghost-owned-c-holdout-") as temp:
        out = Path(temp)
        for arch in ("arm64", "x86_64"):
            for opt in ("O0", "O1", "O2"):
                image = out / "fixture.o"
                subprocess.run([CLANG, "-arch", arch, "-" + opt, "-fno-stack-protector", "-ffp-contract=off",
                                "-c", SOURCE, "-o", image], check=True, timeout=30)
                info = json.loads(subprocess.check_output([CLI, image], timeout=30))
                revisions.add(info["info"]["engineRevision"])
                by_name = {f["name"]: f for f in info["functions"]}
                for name in NAMES:
                    row = check_variant(out, image, arch, opt, name, by_name["_" + name], samples)
                    if row["classification"] in ("incorrect", "oracle-disagreement"):
                        row["failureRecord"] = preserve(row, SOURCE, out / "check.c", image, CLI, CLANG, oracle)
                    rows.append(row)
    counts = {kind: sum(r["classification"] == kind for r in rows)
              for kind in sorted(set(r["classification"] for r in rows))}
    print(json.dumps({"sourceSHA256": sha256(SOURCE.read_bytes()).hexdigest(),
                      "cliSHA256": sha256(CLI.read_bytes()).hexdigest(), "engineRevisions": sorted(revisions),
                      "compiler": subprocess.check_output([CLANG, "--version"], text=True).splitlines()[0],
                      "host": "Apple Silicon; x86_64 original and reconstructed pairs execute via Rosetta",
                      "samplesPerFunction": len(samples), "seed": "0x48db71",
                      "reconstructionCompiler": "-O1 -fsanitize=undefined -fsanitize-trap=undefined",
                      "variantCount": len(rows), "classificationCounts": counts,
                      "sourceFunctions": list(NAMES),
                      "originalComparisons": sum(r["originalComparisons"] for r in rows),
                      "reconstructionComparisons": sum(r["reconstructionComparisons"] for r in rows),
                      "rows": rows}, indent=2))
    return any(kind not in ("correct-on-test-domain", "partial") for kind in counts) or not any(
        r["reconstructionComparisons"] for r in rows)


if __name__ == "__main__":
    raise SystemExit(main())
