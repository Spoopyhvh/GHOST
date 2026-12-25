"""Inventory absent native bodies. Read frozen reports or rebuild the seven development inputs."""
import argparse
from bisect import bisect_left
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import shutil
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tests" / "ghidra_compare"))
import compare as c
from fresh_native import FRESH

LIBRARIES = ("cjson", "heatshrink", "lz4", "md4c", "parson", "tommath", "zlib")


def classify(report, missing):
    ins = [int(row["address"], 16) for row in report["instructions"]]
    ends = {int(f["address"], 16): f for f in report["functions"]}
    counts = Counter()
    for address in missing:
        f = ends.get(address)
        if f is None:
            exhausted = report["info"]["instructionLimitReached"]
            boundary = ins[-1] + report["instructions"][-1]["size"]
            counts["outside_decode" if exhausted and address >= boundary else "start_absent"] += 1
            continue
        if f["semantic"]["status"] != "budget":
            counts["other"] += 1
            continue
        blocks = len(f["cfg"]["nodes"])
        size = bisect_left(ins, int(f["end"], 16)) - bisect_left(ins, address)
        if blocks <= 128 and size <= 512:
            raise ValueError("Budget status and decoded size disagree")
        counts["both" if blocks > 128 and size > 512 else "blocks" if blocks > 128 else "instructions"] += 1
    return counts


def inventory(work, cache, cli):
    manifest = json.loads((cache / "manifest.json").read_text()) if cache else None
    totals = Counter()
    libraries = {}
    programs = {}
    by_arch = {}
    for lib in LIBRARIES:
        libraries[lib] = Counter()
        for arch in c.ARCHES:
            for level in c.LEVELS:
                key = f"{lib}-{arch}-{level}"
                if cache:
                    program = cache / key / "program"
                    digest = sha256(program.read_bytes() + cli).hexdigest()
                    report = json.loads((cache / "answers" / f"ghost-{digest}.json").read_text())["report"]
                    missing = [int(a, 16) for a, state in manifest[key].items() if state == "missing"]
                else:
                    p = c.build(work, work, lib, arch, level)
                    ghost = c.Ghost(p / "program", arch, work)
                    report = ghost.report
                    missing = [a for a, f in c.truth(p)["functions"].items()
                               if f["name"] != "main" and f["size"] >= (4 if arch == "arm64" else 5)
                               and ghost.lines(a) is None]
                counts = classify(report, missing)
                totals.update(counts)
                libraries[lib].update(counts)
                by_arch.setdefault(f"{arch}-{level}", Counter()).update(counts)
                programs[key] = counts
    return {"cli_sha256": sha256(cli).hexdigest(), "total_missing": sum(totals.values()), "totals": totals,
            "by_architecture": by_arch, "libraries": libraries, "programs": programs}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--cache", type=Path, help="read-only replay directory with manifest.json and answers")
    mode.add_argument("--archives", type=Path, help="rebuild from seven <library>.tgz archives")
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit("Archive verification requires Python assertions.")
    cli = c.CLI.read_bytes()
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        if args.archives:
            sources = {**c.SOURCES, **c.HELD_OUT, **FRESH}
            c.SOURCES = {lib: sources[lib] for lib in LIBRARIES}
            for lib in LIBRARIES:
                shutil.copyfile(args.archives / f"{lib}.tgz", work / f"{lib}.tgz")
            c.fetch(work)
        result = inventory(work, args.cache, cli)
    if c.CLI.read_bytes() != cli:
        raise SystemExit("CLI changed during inventory.")
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
