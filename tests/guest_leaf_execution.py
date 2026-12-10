"""Independent oracles and admission boundaries for source-owned Mach-O leaf programs."""
import ctypes
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
import json
import math
from pathlib import Path
import random
import struct
import subprocess
import sys
import tempfile
from threading import Event

ROOT = Path(__file__).resolve().parents[1]
spec = spec_from_file_location("ghost_leaf", ROOT / "Sources/GhostEMU/leaf_guest.py")
leaf = module_from_spec(spec)
sys.modules[spec.name] = leaf
spec.loader.exec_module(leaf)
SOURCE = ROOT / "fixtures/guest_leaf_kernels.c"
MASK = (1 << 64) - 1


def compile_kernel(path, arch, kernel, opt, *, native=False):
    command = ["/usr/bin/xcrun", "clang", "-arch", arch, "-" + opt,
               "-DGHOST_LEAF_" + kernel.upper(), "-fomit-frame-pointer", "-ffp-contract=off",
               "-ffreestanding", "-fno-builtin", "-fno-stack-protector", "-mmacosx-version-min=14"]
    command += ["-dynamiclib"] if native else ["-nostdlib", "-Wl,-static", "-Wl,-no_uuid",
                                               "-Wl,-no_fixup_chains", "-Wl,-e,_ghost_" + kernel]
    subprocess.run(command + [SOURCE, "-o", path], check=True, capture_output=True, timeout=20)


def word(value):
    return struct.unpack("<Q", struct.pack("<d", value))[0]


def oracle(kernel, cells, scalar):
    if kernel == "weighted":
        return ((cells[0] ^ cells[2]) + cells[3] * scalar) & MASK
    if kernel == "blend":
        return ((cells[0] + scalar) & MASK) ^ ((cells[1] - cells[3]) & MASK)
    if kernel == "quotient":
        denominator = cells[0]
        if denominator == 0.0:
            # Python raises on division by zero. The guest ABI masks FP traps.
            sign = math.copysign(1.0, scalar) * math.copysign(1.0, denominator)
            return math.copysign(math.inf, sign)
        return scalar / denominator
    return (cells[0] - cells[1]) * scalar + cells[3]


def vectors(kernel):
    rng = random.Random(0x842572)
    if kernel == "quotient":
        edges = [(1.0, -0.0), (-2.0, 0.0), (3.0, 1.0), (0.0, -1.0),
                 (-0.0, -1.0), (2.0, sys.float_info.min), (2.0, -5e-324),
                 (5e-324, sys.float_info.max), (5e-324, 5e-324)]
        return [([divisor, 0.0, 0.0, 0.0], numerator) for divisor, numerator in edges] + [
            ([rng.uniform(0.1, 10.0), 0.0, 0.0, 0.0], rng.uniform(-10.0, 10.0))
            for _ in range(12)]
    if kernel == "affine":
        data = [([0.0, 0.0, -1.0, -0.0], -2.0), ([1.5, -4.25, 0.0, 5.0], -0.25),
                ([5e-324, 0.0, 0.0, 0.0], 1.0)]
        return data + [([rng.uniform(-1e4, 1e4) for _ in range(4)], rng.uniform(-1, 1))
                       for _ in range(9)]
    data = [([0, 0, 0, 0], 0), ([MASK, MASK, MASK, MASK], MASK),
            ([0, 0, 0, 1], 1 << 63)]
    return data + [([rng.getrandbits(64) for _ in range(4)], rng.getrandbits(64)) for _ in range(9)]


def expect_rejection(function, *args):
    try:
        function(*args)
    except (ValueError, OSError) as reason:
        return str(reason)
    raise AssertionError("Expected rejection")


def main():
    records = []
    denials = {}
    total = 0
    with tempfile.TemporaryDirectory(prefix="ghost-owned-leaves-") as d:
        out = Path(d)
        for kernel in ("quotient", "weighted", "affine", "blend"):
            kind = "f64" if kernel in ("affine", "quotient") else "u64"
            typ = ctypes.c_double if kind == "f64" else ctypes.c_uint64
            to_word = word if kind == "f64" else int
            host = out / (kernel + ".dylib")
            compile_kernel(host, "arm64", kernel, "O0", native=True)
            native_fn = getattr(ctypes.CDLL(str(host)), "ghost_" + kernel)
            native_fn.argtypes = [ctypes.POINTER(typ), typ]
            native_fn.restype = typ
            expected = []
            for values, scalar in vectors(kernel):
                native = native_fn((typ * 4)(*values), scalar)
                answer = to_word(oracle(kernel, values, scalar))
                assert to_word(native) == answer
                expected.append(([to_word(v) for v in values], to_word(scalar), answer))
            for arch in ("arm64", "x86_64"):
                for opt in ("O1", "O2"):
                    path = out / (kernel + "-" + arch + "-" + opt)
                    compile_kernel(path, arch, kernel, opt)
                    digest = sha256(path.read_bytes()).hexdigest()
                    inputs = (path, digest, arch, kind, "_ghost_" + kernel)
                    image = leaf.admit(*inputs)
                    for cells, scalar, answer in expected:
                        guest = leaf.LeafGuest(image, cells, scalar)
                        saved = guest.snapshot()
                        assert int(guest.registers()["sp"], 16) % 16 == (0 if arch == "arm64" else 8)
                        assert all(perms in (1, 5) for _, _, perms in guest.engine.mem_regions())
                        assert guest.run(1, breakpoint=image.entry)["status"] == "breakpoint"
                        first = guest.run(watch="heap")
                        assert first["status"] == "watchpoint"
                        flag = Event()
                        flag.set()
                        assert guest.run(cancel_event=flag)["status"] == "cancelled"
                        resumed = guest.run()
                        assert resumed["status"] == "returned" and int(resumed["result"], 16) == answer
                        guest.restore(saved)
                        replay = guest.run()
                        assert replay["trace"] == first["trace"] + resumed["trace"]
                        assert replay["result"] == resumed["result"] and replay["fileSHA256"] == digest
                        assert guest.read_memory("heap", 0, 32) == struct.pack("<4Q", *cells)
                        total += 1
                    assert sha256(path.read_bytes()).hexdigest() == digest
                    records.append({"arch": arch, "kernel": kernel, "opt": opt, "cases": len(expected),
                                    "instructionCount": len(image.instructions), "sha256": digest})
                    if opt == "O1" and kernel == "weighted":
                        # Approval follows the captured bytes even if a development build
                        # subsequently replaces the file at the same location.
                        rebuilt = out / ("rebuilt-" + arch)
                        rebuilt.write_bytes(image.bytes)
                        approved = leaf.admit(rebuilt, *inputs[1:])
                        rebuilt.write_bytes(host.read_bytes())
                        denials[arch + " replaced file"] = expect_rejection(leaf.admit, rebuilt, *inputs[1:])
                        old_run = leaf.LeafGuest(approved, expected[1][0], expected[1][1]).run()
                        assert old_run["fileSHA256"] == digest and int(old_run["result"], 16) == expected[1][2]
                        for label, args in [
                            ("digest", (path, "0" * 64, *inputs[2:])),
                            ("ISA", (path, digest, "x86_64" if arch == "arm64" else "arm64", kind, inputs[-1])),
                            ("symbol", (*inputs[:-1], "_ghost_other")),
                            ("wrong ABI", (*inputs[:3], "f64", inputs[-1])),
                        ]:
                            denials[arch + " " + label] = expect_rejection(leaf.admit, *args)
                    if opt == "O2" and kernel == "affine":
                        denials[arch + " infinite scalar"] = expect_rejection(leaf.LeafGuest, image,
                                                                              [0] * 4, word(float("inf")))
                if kernel == "weighted":
                    for rejected, label in (("storing", "mutable function"), ("wider", "five-element function")):
                        unsupported = out / (arch + "-" + rejected)
                        compile_kernel(unsupported, arch, rejected, "O2")
                        denials[arch + " " + label] = expect_rejection(
                            leaf.admit, unsupported, sha256(unsupported.read_bytes()).hexdigest(),
                            arch, "u64", "_ghost_" + rejected)
            cli = subprocess.run([sys.executable, "-I", spec.origin, str(path), "--arch", arch,
                                  "--abi", kind, "--symbol", inputs[-1], "--approve-sha256", digest,
                                  "--array", *(hex(x) for x in expected[1][0]), "--scalar",
                                  hex(expected[1][1]), "--trace-limit", "0"],
                                 check=True, capture_output=True, timeout=15)
            reply = json.loads(cli.stdout)
            assert reply["traceTruncated"] and not reply["trace"]
            assert reply["resultEncoding"] == ("ieee754-binary64-bits" if kind == "f64" else "unsigned-64")
            assert reply["verifiedInstructionCount"] == len(image.instructions)
            assert reply["status"] == "returned" and int(reply["result"], 16) == expected[1][2]
            denials[kernel + " dynamic library"] = expect_rejection(
                leaf.admit, host, sha256(host.read_bytes()).hexdigest(), "arm64", kind, inputs[-1])
        link = out / "symlink"
        link.symlink_to(path)
        denials["symlink"] = expect_rejection(leaf.capture, link, digest)
    print(json.dumps({"programs": records, "comparisons": total, "denials": denials,
                      "cliCases": len({record["kernel"] for record in records}), "oracle": "Host separately compiled O0 plus independent Python formulas",
                      "inputCoverage": "12 vectors per original kernel and 21 for division, reused across architectures and optimization levels.",
                      "sourceSHA256": sha256(SOURCE.read_bytes()).hexdigest(),
                      "unicorn": leaf.lab.uc.__version__}, indent=2))


if __name__ == "__main__":
    main()
