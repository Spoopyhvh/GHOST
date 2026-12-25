"""Totals-only native replay. See FRESH_NATIVE.md for the frozen protocol."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil
import tempfile

import compare as c


PARSON = "ec53fb6528b45811df9db0db22cab96a94a96a11"
FRESH = {
    "parson": ("https://codeload.github.com/kgabis/parson/tar.gz/" + PARSON,
               "9ca55b19539a019dd86234543a965be4533be600a8d2539d0046322888df4a41",
               PARSON, ["parson"], []),
    "lz4": ("https://codeload.github.com/lz4/lz4/tar.gz/refs/tags/v1.10.0",
            "537512904744b35e232912055ccf8ec66d768639ff3abe5788d90d792ec5f48b",
            "1.10.0", ["lib/lz4"], []),
}
REPEATS = 3


def digest(file):
    return sha256(file.read_bytes()).hexdigest()


def original(spawn, p):
    first = c.execute(spawn, p, p / "program")
    if first[0] != 0 or first[1].count("\n") <= 100:
        raise RuntimeError(f"{p.name}: original failed, status {first[0]}")
    for _ in range(REPEATS - 1):
        if c.execute(spawn, p, p / "program")[:2] != first[:2]:
            raise RuntimeError(f"{p.name}: original differed between runs")
    return first[1]


def run_case(work, spawn, lib, arch, level, pool, preflight):
    p = c.build(work, work, lib, arch, level)
    expected = original(spawn, p)
    if preflight:
        return {"baseline_passed": 1}
    facts, symbols = c.truth(p), c.truth_symbols(p)
    slot = hex(symbols["_harness_slot"])
    (p / "entry.s").write_text(c.ENTRY[arch])
    c.need(c.run("clang", "-arch", arch, "-c", p / "entry.s", "-o", p / "entry.o"))
    tool = c.Ghost(p / "program", arch, work)

    def classify(address):
        if facts["functions"][address]["size"] < (4 if arch == "arm64" else 5):
            return "too_short"
        program = c.patched(p, facts, symbols, address, arch)
        observed = False
        for control in ("one", "zero"):
            status, output, _ = c.execute(spawn, p, program, slot, control)
            if status in (4, 5, 98, 99):
                raise RuntimeError("control infrastructure failed")
            observed |= status != 0 or output != expected
        if not observed:
            return "unobserved"
        if tool.text(address) is None:
            return "no_body"
        if tool.unknown(address):
            return "unknown"
        row = c.attempt(tool, spawn, p, program, slot, address, arch, expected)
        if not row["compiled"]:
            return "compile_failed"
        matches = int(row["matched"])
        library = p / f"{tool.name}-{address:x}.dylib"
        for _ in range(REPEATS - 1):
            status, output, notes = c.execute(spawn, p, program, slot, library)
            called = re.search(r"calls (\d+)", notes)
            matches += int(status == 0 and output == expected and bool(called) and int(called[1]) > 0)
        return "matched" if matches == REPEATS else "intermittent" if matches else "failed"

    addresses = [a for a, f in facts["functions"].items() if f["name"] != "main"]
    counts = Counter(pool.map(classify, addresses))
    counts["total"] = len(addresses)
    counts["observable"] = counts["total"] - counts["too_short"] - counts["unobserved"]
    counts["compiled"] = counts["matched"] + counts["intermittent"] + counts["failed"]
    return counts


def main():
    if not __debug__:
        raise SystemExit("Python assertions are required for the pinned archive checks.")
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--preflight", action="store_true", help="fresh original workloads only, no GHOST")
    mode.add_argument("--smoke", action="store_true", help="development heatshrink only, including GHOST")
    mode.add_argument("--score", metavar="CLI_SHA256", help="evaluate the frozen GHOST binary")
    parser.add_argument("--archives", type=Path, help="offline directory containing the pinned .tgz files")
    parser.add_argument("--jobs", type=int, default=4)
    args = parser.parse_args()
    c.SOURCES = {"heatshrink": c.SOURCES["heatshrink"]} if args.smoke else FRESH
    results = {"mode": "smoke" if args.smoke else "preflight" if args.preflight else "score",
               "clang": c.need(c.run("clang", "--version")).splitlines()[0],
               "sources": {k: v[1] for k, v in c.SOURCES.items()}, "repeats": REPEATS, "programs": {}}
    files = ["fresh_native.py", "compare.py", "spawn.c", "main.c", "harness.h", "ghost_prelude.h"]
    files.extend(f"{lib}_workload.c" for lib in c.SOURCES)
    results["protocol_sha256"] = sha256("".join(digest(c.HERE / file) for file in files).encode()).hexdigest()
    if not args.preflight:
        results["cli_sha256"] = digest(c.CLI)
        if args.score is not None and args.score != results["cli_sha256"]:
            raise SystemExit("GHOST binary does not match the frozen digest.")
    with tempfile.TemporaryDirectory(prefix="ghost-native-") as folder:
        work = Path(folder)
        if args.archives:
            for lib in c.SOURCES:
                shutil.copyfile(args.archives / f"{lib}.tgz", work / f"{lib}.tgz")
        c.fetch(work)
        spawn = work / "spawn"
        c.need(c.run("clang", "-O1", c.HERE / "spawn.c", "-o", spawn))
        cases = [("heatshrink", "arm64", "O2")] if args.smoke else [
            (lib, arch, level) for lib in FRESH for arch in c.ARCHES for level in c.LEVELS]
        totals = Counter()
        with ThreadPoolExecutor(args.jobs) as pool:
            for case in cases:
                try:
                    counts = run_case(work, spawn, *case, pool, args.preflight)
                except Exception as error:
                    if args.preflight or args.smoke:
                        raise
                    raise SystemExit(f"{'-'.join(case)}: replay aborted ({type(error).__name__})") from None
                results["programs"]["-".join(case)] = counts
                totals.update(counts)
        if not args.preflight and digest(c.CLI) != results["cli_sha256"]:
            raise SystemExit("GHOST binary changed during replay.")
        if args.smoke and (not totals["observable"] or not totals["matched"]):
            raise SystemExit("Smoke run found no observable workload or no successful replacement.")
        results["totals"] = totals
    print(json.dumps(results, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
