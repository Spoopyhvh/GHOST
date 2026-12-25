"""Build the second native corpus and run only its original workloads."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import tempfile

import compare as c


SDS = "5347739b1581fcba74fd5cab1fc21d2aef317d71"
FIXMATH = "d308e466e1a09118d03f677c52e5fbf402f6fdd0"
SOURCES = {
    "sds": ("https://codeload.github.com/antirez/sds/tar.gz/" + SDS,
            "37a4afd7d2b766609dfb0c2e3da84eaec74d00302165c0d04a0f42b204dfb295",
            SDS, ["sds"], []),
    "fixmath": ("https://codeload.github.com/PetteriAimonen/libfixmath/tar.gz/" + FIXMATH,
                "3b073a5b756d1753fc2c3a18c217fd63396b77579b1ca9967c0a9d56f58254f6",
                FIXMATH, ["libfixmath/fix16" + suffix
                          for suffix in ("", "_exp", "_sqrt", "_str", "_trig")], ["-fwrapv"]),
}
REPEATS = 3


def preflight(work, spawn, lib, arch, level):
    p = c.build(work, work, lib, arch, level)
    # One shim per public entry point referenced by the external workload.
    bindings = (p / "shims.s").read_text().count(".globl ")
    if bindings < 20:
        raise RuntimeError(f"{p.name}: fewer than 20 API bindings")
    expected = None
    for _ in range(REPEATS):
        status, output, _ = c.execute(spawn, p, p / "program")
        if status != 0 or output.count("\n") <= 100:
            raise RuntimeError(f"{p.name}: original workload failed, status {status}")
        if expected is not None and output != expected:
            raise RuntimeError(f"{p.name}: inconsistent original output")
        expected = output
    return {"api_bindings": bindings, "workload_lines": expected.count("\n")}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preflight", required=True, action="store_true")
    parser.add_argument("--archives", type=Path, help="directory with sds.tgz and fixmath.tgz")
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit("Python assertions are required for source archive verification.")
    results = {"mode": "originals_only", "repeats": REPEATS, "programs": {},
               "clang": c.need(c.run("clang", "--version")).splitlines()[0],
               "archives": {lib: source[1] for lib, source in SOURCES.items()}}
    files = ["round2_preflight.py", "compare.py", "spawn.c", "main.c", "harness.h"]
    files.extend(f"{name}_workload.c" for name in SOURCES)
    results["protocol_sha256"] = hashlib.sha256(b"".join(
        hashlib.sha256((c.HERE / f).read_bytes()).digest() for f in files)).hexdigest()
    with tempfile.TemporaryDirectory(prefix="round2-originals-") as folder:
        work = Path(folder)
        c.SOURCES = SOURCES
        if args.archives:
            for name in SOURCES:
                shutil.copyfile(args.archives / f"{name}.tgz", work / f"{name}.tgz")
        c.fetch(work)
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
