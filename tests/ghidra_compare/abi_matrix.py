"""Replay small ABI fixtures in isolation, including non-default optimization levels."""
import argparse
from collections import Counter
import json
from pathlib import Path
import tempfile

import compare as c
from fresh_native import original


def check(work, spawn, arch, level, chosen):
    p = c.build(work, c.HERE, "abi", arch, level)
    expected = original(spawn, p)
    assert len(expected.splitlines()) == 24 * 9
    facts, symbols = c.truth(p), c.truth_symbols(p)
    slot = hex(symbols["_harness_slot"])
    (p / "entry.s").write_text(c.ENTRY[arch])
    c.need(c.run("clang", "-arch", arch, "-c", p / "entry.s", "-o", p / "entry.o"))
    tool = c.Ghost(p / "program", arch, work)
    for address, f in facts["functions"].items():
        name = f["name"]
        if name == "main" or (chosen and (arch, level, name) not in chosen):
            continue
        row = {"arch": arch, "level": level, "function": name, "address": hex(address)}
        if f["size"] < (4 if arch == "arm64" else 5) or tool.lines(address) is None:
            yield dict(row, result="missing")
            continue
        row["status"] = tool.functions[address]["semantic"]["status"]
        if unknown := tool.unknown(address):
            yield dict(row, result="unsupported", unknown=unknown)
            continue
        program = c.patched(p, facts, symbols, address, arch)
        run = c.attempt(tool, spawn, p, program, slot, address, arch, expected)
        yield dict(row, result="matched" if run["matched"] else "wrong" if run["compiled"] else "compile_failed",
                   detail=run.get("why", run.get("error")))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--keep", type=Path, help="new directory in which to keep builds")
    parser.add_argument("--only", nargs=3, action="append", metavar=("ARCH", "OPT", "NAME"))
    args = parser.parse_args()
    chosen = {tuple(case) for case in args.only or []}
    counts = Counter()
    c.SOURCES = {"abi": (None, None, None, ["cases"], [])}
    with tempfile.TemporaryDirectory() as folder:
        work = args.keep.resolve() if args.keep else Path(folder)
        if args.keep:
            work.mkdir()
        spawn = work / "spawn"
        c.need(c.run("clang", "-O1", c.HERE / "spawn.c", "-o", spawn))
        for arch in c.ARCHES:
            for level in ("O0", "O1", "O2", "Os"):
                if chosen and not any((a, l) == (arch, level) for a, l, _ in chosen):
                    continue
                for row in check(work, spawn, arch, level, chosen):
                    print(json.dumps(row), flush=True)
                    counts[row["result"]] += 1
    assert sum(counts.values()) == (len(chosen) if chosen else 8 * 11), counts
    if counts["wrong"] or counts["compile_failed"]:
        raise SystemExit(str(counts))


if __name__ == "__main__":
    main()
