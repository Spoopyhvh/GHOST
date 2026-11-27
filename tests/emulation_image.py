"""Verify actual Mach-O mapping and fixture execution against a host C oracle."""
from hashlib import sha256
from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import random
import struct
import subprocess
import sys
import tempfile
from time import perf_counter
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = spec_from_file_location("ghost_image_lab", ROOT / "Sources/GhostEMU/image_lab.py")
lab = module_from_spec(spec)
sys.modules[spec.name] = lab
spec.loader.exec_module(lab)

MASK = (1 << 64) - 1


def expect_error(call, *args):
    try:
        call(*args)
    except ValueError:
        return
    raise AssertionError("Expected operation to reject invalid input")


def verify_guard(arch, address, expected_operation):
    guest = lab.ImageGuest(arch, 1, 2, 3)
    carrier = "x0" if arch == "arm64" else "rdi"
    guest.engine.reg_write(guest.ids[carrier], address(guest))
    failure = guest.run()
    assert failure["status"] == "fault", failure
    assert failure["fault"]["unicornAccess"] == expected_operation, failure["fault"]


def verify_one(arch, optimization, label, left, right, scale, expected):
    guest = lab.ImageGuest(arch, left, right, scale, optimization=optimization)
    start = guest.registers()
    assert int(start["sp"], 16) % 16 == (0 if arch == "arm64" else 8)
    assert ("q31" if arch == "arm64" else "xmm15") in start
    data = next(row for row in guest.regions if row.name == "__DATA")
    offset = guest.image.zero_fill_probe - data.start
    assert offset >= data.backed
    assert guest.read_memory("__DATA", offset, 8) == b"\0" * 8

    saved = guest.snapshot()
    assert guest.run(1, breakpoint=guest.image.entry)["status"] == "breakpoint"
    accessed = guest.run(watch="heap")
    assert accessed["status"] == "watchpoint"
    assert any(memory["region"] == "heap" for memory in accessed["trace"][-1]["memory"])
    finish = guest.run()
    assert finish["status"] == "returned", (arch, optimization, label, finish)
    assert struct.unpack("<Q", guest.read_memory("__DATA", offset, 8)) == (1,)

    guest.restore(saved)
    assert guest.registers() == start
    assert guest.read_memory("__DATA", offset, 8) == b"\0" * 8
    assert struct.unpack("<QQQ", guest.read_memory("heap", 0, 24)) == (left, right, 0)
    replay = guest.run()
    assert replay["status"] == "returned"
    assert replay["trace"] == accessed["trace"] + finish["trace"]
    assert replay["result"] == finish["result"]
    assert replay["sample"] == finish["sample"]
    assert tuple(int(value, 16) for value in (*replay["sample"], replay["result"])) == expected
    observed = [event for step in replay["trace"] for event in step["memory"]]
    assert any(event["access"] == "write" and event["region"] == "__DATA" for event in observed)
    assert any(event["access"] == "write" and event["region"] == "heap" for event in observed)
    assert all(not (flags & lab.uc.UC_PROT_WRITE and flags & lab.uc.UC_PROT_EXEC)
               for _, _, flags in guest.engine.mem_regions())


def budgets_and_policy(arch):
    guest = lab.ImageGuest(arch, 1, 2, 3)
    expect_error(guest.read_memory, "missing", 0, 4)
    expect_error(guest.read_memory, "heap", lab.PAGE - 1, 2)
    expect_error(guest.read_memory, "heap", 0, 65)
    bad_pc = lab.ImageGuest(arch, 1, 2, 3)
    bad_pc.engine.reg_write(bad_pc.ids["pc"], lab.HEAP)
    assert bad_pc.run(1)["fault"]["code"] == "unverified-instruction"
    expect_error(guest.restore, lab.ImageGuest(arch, 1, 2, 3).snapshot())
    for steps in (0, 129, True):
        expect_error(guest.run, steps)
    try:
        guest.run(breakpoint=lab.HEAP)
    except ValueError:
        pass
    else:
        raise AssertionError("Heap cannot be a breakpoint")
    with patch.object(lab, "monotonic", side_effect=(1.0, 1.002)):
        assert guest.run(1, timeout_ms=1)["status"] == "time-budget"
    saved = guest.snapshot()
    for _ in range(lab.MAX_STEPS * 2):
        assert guest.run(1, trace_limit=0)["traceTruncated"]
        guest.restore(saved)
    assert guest.run(1)["status"] == "lifetime-instruction-budget"

    verify_guard(arch, lambda _guest: lab.HEAP - lab.PAGE, lab.uc.UC_MEM_READ_UNMAPPED)
    verify_guard(arch, lambda _guest: lab.HEAP + lab.PAGE, lab.uc.UC_MEM_READ_UNMAPPED)
    verify_guard(arch, lambda current: current.image.entry, lab.uc.UC_MEM_WRITE_PROT)


def planner_boundaries():
    safe = {
        "status": "inspected", "pageSize": lab.PAGE, "format": "Mach-O 64",
        "mappedBytes": lab.PAGE, "requirements": {"recordedRelocations": 0},
        "items": [{
            "status": "file-plan", "name": "__TEXT", "address": "0x4000", "size": "0x1000",
            "offset": "0x0", "fileSize": "0x1000", "permissions": "r-x",
        }],
    }
    assert lab.planned_mappings(safe, 4096)[0].backed == 4096
    static_region = safe["items"][0]
    for invalid in [
        {"status": "partial"},
        {"requirements": {"recordedRelocations": 1}},
        {"requirements": {"recordedImports": 1}},
        {"items": [{**static_region, "permissions": "rwx"}]},
        {"items": [{**static_region, "offset": "0x1"}]},
        {"items": [static_region, {**static_region, "name": "__DATA", "address": "0x4fff"}]},
        {"items": [{**static_region, "address": hex(lab.HEAP - lab.PAGE)}]},
        {"items": [{**static_region, "address": "0xfffffffffffff000"}]},
        {"items": [static_region, {"status": "reservation", "name": "__PAGEZERO",
                                   "address": "0x0", "size": "0x5000", "offset": "0x0",
                                   "fileSize": "0x0", "permissions": "---"}]},
    ]:
        expect_error(lab.planned_mappings, {**safe, **invalid}, 4096)


def main():
    planner_boundaries()
    authored = [(0, 0, 0), (1, 2, 3), (MASK, MASK, MASK), (1 << 63, 17, 1 << 63),
                (MASK - 2, 13, 9), (0x0123456789ABCDEF, 0xFEDCBA9876543210, 0x12345)]
    heldout = random.Random(0x873A2)
    test_vectors = authored + [tuple(heldout.getrandbits(64) for _ in range(3)) for _ in range(10)]
    results = []
    with tempfile.TemporaryDirectory(prefix="ghost-image-oracle-") as directory:
        oracle = Path(directory) / "oracle"
        fixture_before = sha256(lab.SOURCE.read_bytes()).hexdigest()
        subprocess.run(["/usr/bin/xcrun", "clang", "-O1", "-DGHOST_NATIVE_ORACLE",
                        lab.SOURCE, "-o", oracle], check=True, timeout=20)
        expected = []
        for left, right, scale in test_vectors:
            output = subprocess.check_output([oracle, hex(left), hex(right), hex(scale)], timeout=5)
            native = tuple(int(word, 16) for word in output.split())
            calculated = ((left + 3) * scale) & MASK
            checksum = right ^ calculated
            assert native == (left, calculated, checksum, (checksum + 1) & MASK)
            expected.append(native)
        loaded = []
        for arch in lab.CPU_TYPES:
            for optimization in ("O0", "O2"):
                prepare = perf_counter()
                image = lab.load_fixture(arch, optimization)
                image_ms = round((perf_counter() - prepare) * 1000, 2)
                start = perf_counter()
                for row, (values, result) in enumerate(zip(test_vectors, expected)):
                    verify_one(arch, optimization, row, *values, result)
                loaded.append((arch, optimization, sha256(image.bytes).hexdigest()))
                results.append({"architecture": arch, "optimization": optimization,
                                "cases": len(expected), "additionalSeededCases": len(expected) - len(authored),
                                "compileAndPlanMs": image_ms,
                                "comparisonMs": round((perf_counter() - start) * 1000, 2),
                                "instructions": len(image.instructions), "imageBytes": len(image.bytes),
                                "mappedImageBytes": sum(region.size for region in image.regions),
                                "mappedStackHeapBytes": 2 * lab.PAGE,
                                "zeroFillBytes": sum(region.size - region.backed for region in image.regions
                                                     if region.permissions == "rw-")})
            budgets_and_policy(arch)
        lab.load_fixture.cache_clear()
        for arch, optimization, digest in loaded:
            assert sha256(lab.load_fixture(arch, optimization).bytes).hexdigest() == digest
        assert sha256(lab.SOURCE.read_bytes()).hexdigest() == fixture_before
        lab.load_fixture.cache_clear()
        modified = Path(directory) / "tampered.c"
        modified.write_bytes(lab.SOURCE.read_bytes() + b" ")
        with patch.object(lab, "SOURCE", modified):
            expect_error(lab.load_fixture, "arm64", "O2")

        launcher = ROOT / "scripts/run-guest-image-lab.sh"
        reject = subprocess.run([launcher, oracle, "0x1", "0x2", "0x3"], cwd=directory,
                                capture_output=True, timeout=10)
        assert reject.returncode == 2
        assert b"invalid choice" in reject.stderr
        official_cli = subprocess.run([launcher, "arm64", "0x1", "0x2", "0x3", "--replay"],
                                      cwd=directory, capture_output=True, check=True, timeout=10)
        run = json.loads(official_cli.stdout)
        assert run["replayMatches"] and run["status"] == "returned"
        assert int(run["result"], 16) == expected[1][-1]
    print(json.dumps({"scope": "Repository-pinned freestanding Mach-O fixtures",
                      "comparisonCount": sum(row["cases"] for row in results),
                      "heldoutDefinition": "Separate seeded values for the same function",
                      "nativeOracle": "Apple clang -O1 host C program and independent integer formula",
                      "guards": "Protected code, unmapped heap guards, budget and overlap tests",
                      "command": ".deps/bin/python -I tests/emulation_image.py",
                      "jitRequirement": "Run with normal local JIT permissions. The managed agent sandbox requires approval.",
                      "results": results}, indent=2))


if __name__ == "__main__":
    main()
