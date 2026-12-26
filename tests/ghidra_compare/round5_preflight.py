"""Prepare the next independent native corpus using only original programs."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import tempfile

import compare as c
from round2_preflight import REPEATS, preflight


CSV = "b1d5212831842ee5869d99bc208a21837e4037d5"
BTREE = "d53aaddbe282cc32253e5a5e9f5b17f3de2056a2"
SOURCES = {
    "csv": ("https://codeload.github.com/rgamble/libcsv/tar.gz/" + CSV,
            "328ccd918edeeeea52164f7c43500d3ce2f039594c0c81b0aa2e6041bce88ec4",
            CSV, ["libcsv"], []),
    "btree": ("https://codeload.github.com/tidwall/btree.c/tar.gz/" + BTREE,
              "64499f29b282554855c0d91441cf38e6887af0087d2ebc96c9d4ee195299850e",
              BTREE, ["btree"], []),
}


def prepare(work, archives=None):
    """The scorer and preflight use the same complete, build-ready archives."""
    if not __debug__:
        raise RuntimeError("Python assertions are required for source archive verification.")
    c.SOURCES = SOURCES
    if archives:
        for name in SOURCES:
            shutil.copyfile(archives / f"{name}.tgz", work / f"{name}.tgz")
    c.fetch(work)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preflight", required=True, action="store_true")
    parser.add_argument("--archives", type=Path, help="directory with csv.tgz and btree.tgz")
    args = parser.parse_args()
    results = {"mode": "originals_only", "repeats": REPEATS, "programs": {},
               "clang": c.need(c.run("clang", "--version")).splitlines()[0],
               "archives": {lib: source[1] for lib, source in SOURCES.items()}}
    files = ["round5_preflight.py", "round2_preflight.py", "compare.py", "spawn.c", "main.c", "harness.h"]
    files.extend(f"{name}_workload.c" for name in SOURCES)
    results["protocol_sha256"] = hashlib.sha256(b"".join(
        hashlib.sha256((c.HERE / f).read_bytes()).digest() for f in files)).hexdigest()
    with tempfile.TemporaryDirectory(prefix="round5-originals-") as folder:
        work = Path(folder)
        prepare(work, args.archives)
        spawn = work / "spawn"
        c.need(c.run("clang", "-O1", c.HERE / "spawn.c", "-o", spawn))
        for lib in SOURCES:
            for arch in c.ARCHES:
                for level in c.LEVELS:
                    key = f"{lib}-{arch}-{level}"
                    results["programs"][key] = preflight(work, spawn, lib, arch, level)
    print(json.dumps(results, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
