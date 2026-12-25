"""Count explicit blockers on the five development libraries without scoring.

One function build can have more than one blocker. A body with no blockers
still needs compilation and execution to establish a workload match.
"""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import shutil
import tempfile

import compare as c


def inventory(work, key):
    lib, arch, level = key
    p = c.build(work, work, lib, arch, level)
    tool = c.Ghost(p / "program", arch, work)
    facts = c.truth(p)["functions"]
    counts, blockers, sole = Counter(), Counter(), Counter()
    for address, fact in facts.items():
        if fact["name"] == "main" or fact["size"] < (4 if arch == "arm64" else 5):
            continue
        if tool.lines(address) is None:
            counts["no_body"] += 1
            continue
        unknown = tool.unknown(address)
        if unknown:
            counts["blocked"] += 1
            blockers.update(unknown)
            if len(unknown) == 1:
                sole.update(unknown)
        else:
            counts["eligible"] += 1
    return counts, blockers, sole


def main():
    if not __debug__:
        raise SystemExit("Archive verification requires Python assertions.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archives", type=Path, help="offline directory of pinned .tgz archives")
    args = parser.parse_args()
    c.SOURCES = {**c.SOURCES, **c.HELD_OUT}
    digest = sha256(c.CLI.read_bytes()).hexdigest()
    result = {"cli_sha256": digest, "programs": {}, "architectures": {}}
    with tempfile.TemporaryDirectory(prefix="ghost-blockers-") as directory:
        work = Path(directory)
        if args.archives:
            for lib in c.SOURCES:
                shutil.copyfile(args.archives / f"{lib}.tgz", work / f"{lib}.tgz")
        c.fetch(work)
        for arch in c.ARCHES:
            counts, blockers, sole = Counter(), Counter(), Counter()
            for lib in c.SOURCES:
                for level in c.LEVELS:
                    key = lib, arch, level
                    rows, reasons, only = inventory(work, key)
                    result["programs"]["-".join(key)] = rows
                    counts.update(rows)
                    blockers.update(reasons)
                    sole.update(only)
            result["architectures"][arch] = dict(counts=counts, blockers=blockers, sole=sole)
    if sha256(c.CLI.read_bytes()).hexdigest() != digest:
        raise SystemExit("CLI changed during measurement.")
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
