"""Compare reconstructed C with original A64 integer routines on Apple Silicon."""
import ctypes
import itertools
import json
import os
from pathlib import Path
import random
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = Path(os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI"))
CC = "/usr/bin/clang"
U64 = ctypes.c_uint64


def native_function(library, name):
    function = getattr(library, name)
    function.argtypes = [U64, U64]
    function.restype = U64
    return function


def main():
    assembly = [".text"]
    names = []
    for bits, op, shift, edge in itertools.product(
        (32, 64), ("add", "sub", "eor", "and", "orr"), ("lsl", "lsr"), (False, True)
    ):
        reg = "x" if bits == 64 else "w"
        count = bits - 1 if edge else 5
        name = f"case_{bits}_{op}_{shift}_{count}"
        names.append(name)
        assembly.extend([f".globl _{name}", f"_{name}:",
                         f"{op} {reg}0, {reg}1, {reg}0, {shift} #{count}"])
        if bits == 32:
            # The upper half in x0 must be cleared before this 64-bit operation.
            assembly.append("eor x0, x0, x1")
        assembly.append("ret")
    for name, body in {
        "extended_add": ["add x0, x1, w0, uxtw #4"],
        "extended_sub": ["sub x0, x0, w1, uxtw"],
        "signed_add": ["add x0, x1, w0, sxtw #4"],
        "signed_sub": ["sub x0, x0, w1, sxtw"],
        "fold_signed": ["mov x0, #-1", "sub x0, x0, w0, sxtw #4"],
        "case_fold": ["mov x0, #-1", "mov x1, #5", "sub w0, w1, w0, lsr #31"],
        "case_flags": ["cmp x0, x1", "add x0, x0, x1, lsl #4", "csel x0, x0, x1, lo"],
        "extract_high": ["ubfx x0, x0, #43, #18"],
        "extract_word": ["ubfx w0, w1, #9, #16", "add x0, x0, x1"],
        "extract_constant": ["mov x0, #-1", "ubfx x0, x0, #58, #3"],
        "long_add": ["umaddl x0, w0, w1, x0"],
        "long_sub": ["umsubl x0, w0, w1, x1"],
        "long_constant": ["mov x0, #-1", "mov x1, #-3", "umaddl x0, w1, w0, x1"],
        "case_zero": ["orr x0, xzr, x0, lsr #17"],
    }.items():
        names.append(name)
        assembly.extend([f".globl _{name}", f"_{name}:", *body, "ret"])
    assembly.extend([".globl _decline", "_decline:", "adds x0, x0, x1, lsr #3", "ret"])
    with tempfile.TemporaryDirectory() as temp:
        out = Path(temp)
        asm, obj, lib, c = (out / f for f in ("shift.s", "shift.o", "shift.dylib", "lifted.c"))
        asm.write_text("\n".join(assembly) + "\n")
        subprocess.run([CC, "-arch", "arm64", "-c", asm, "-o", obj], check=True)
        report = json.loads(subprocess.check_output([CLI, obj]))
        functions = {fn["name"][1:]: fn["semantic"] for fn in report["functions"]}
        assert functions["decline"]["status"] == "partial"
        # The decompiler accepts a wider set of operations than GhostProof.
        # Even fully constant-folded examples must remain outside its allowlist.
        proof_check = """
            import { compareNativeProjections } from "./Sources/GhostProof/native.mjs";
            import fs from "node:fs";
            for (const fn of JSON.parse(fs.readFileSync(0))) {
                const carriers = fn.semantic.inputs;
                const result = await compareNativeProjections(fn, fn, carriers, carriers);
                if (result.status !== "unsupported") throw Error(fn.name + ": " + result.status);
            }
        """
        subprocess.run(["node", "--input-type=module", "-e", proof_check], cwd=ROOT,
                       input=json.dumps(report["functions"]), text=True, check=True)
        source = ["#include <stdint.h>"]
        for name in names:
            model = functions[name]
            assert model["status"] == "modeled", (name, model["diagnostics"])
            source.append(f"uint64_t reconstructed_{name}(uint64_t a, uint64_t b) {{")
            for register in model["inputs"]:
                parameter = {"x0": "a", "x1": "b", "w0": "a", "w1": "b"}[register]
                source.append(f"uint{model['valueBits']}_t in_{register} = {parameter};")
            source.extend(line["text"] for line in model["lines"])
            source.append("}")
        c.write_text("\n".join(source) + "\n")
        subprocess.run([CC, "-arch", "arm64", "-dynamiclib", "-O2", "-fsanitize=undefined",
                        "-fsanitize-trap=undefined", c, obj, "-o", lib], check=True)
        library = ctypes.CDLL(str(lib))
        boundaries = (0, 1, 31, 32, 1 << 31, (1 << 32) - 1, 1 << 32, 1 << 63, (1 << 64) - 1)
        rng = random.Random(1024)
        vectors = list(itertools.product(boundaries, repeat=2))
        vectors.extend((rng.getrandbits(64), rng.getrandbits(64)) for _ in range(32))
        for name in names:
            original = native_function(library, name)
            reconstructed = native_function(library, "reconstructed_" + name)
            for a, b in vectors:
                assert reconstructed(a, b) == original(a, b), (name, a, b)
    print(f"{len(names)} ARM64 routines, {len(names) * len(vectors)} native comparisons, one explicit decline")


if __name__ == "__main__":
    main()
