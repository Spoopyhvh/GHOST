"""Prepare the next independent native corpus using only original programs."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import tempfile

import compare as c
from round2_preflight import REPEATS, preflight


FORT = "0d16bee7eca0e25f4fca82e4d06249b28fd09359"
INIPARSER = "4fff3f22b63819d30ad5c2e4d7c7df9ec272cffc"
SOURCES = {
    "fort": ("https://codeload.github.com/seleznevae/libfort/tar.gz/" + FORT,
             "e56faae5122c4a313349d00a6ce0d2613278d263fe4559594bf1402819675aaa",
             FORT, ["lib/fort"], []),
    "iniparser": ("https://codeload.github.com/ndevilla/iniparser/tar.gz/" + INIPARSER,
                  "d45bdff79418c1f1df467da15941cef9270b33f7e04e3aed7c61f2b3da5ae270",
                  INIPARSER, ["src/dictionary", "src/iniparser"], []),
}


def prepare(work, archives=None):
    c.SOURCES = SOURCES
    if archives:
        for name in SOURCES:
            shutil.copyfile(archives / f"{name}.tgz", work / f"{name}.tgz")
    c.fetch(work)
    # Reproduce the pinned release's CMake configure_file step.
    ini = work / "iniparser"
    template = (ini / "cmake/version.h.in").read_text()
    for part, value in zip(("MAJOR", "MINOR", "PATCH"), ("4", "3", "2")):
        template = template.replace(f"@PROJECT_VERSION_{part}@", value)
    (ini / "src/version.h").write_text(template)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preflight", required=True, action="store_true")
    parser.add_argument("--archives", type=Path, help="directory with fort.tgz and iniparser.tgz")
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit("Python assertions are required for source archive verification.")
    results = {"mode": "originals_only", "repeats": REPEATS, "programs": {},
               "clang": c.need(c.run("clang", "--version")).splitlines()[0],
               "archives": {lib: source[1] for lib, source in SOURCES.items()}}
    files = ["round4_preflight.py", "round2_preflight.py", "compare.py", "spawn.c", "main.c", "harness.h"]
    files.extend(f"{name}_workload.c" for name in SOURCES)
    results["protocol_sha256"] = hashlib.sha256(b"".join(
        hashlib.sha256((c.HERE / f).read_bytes()).digest() for f in files)).hexdigest()
    with tempfile.TemporaryDirectory(prefix="round4-originals-") as folder:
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
