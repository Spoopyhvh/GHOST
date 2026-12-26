"""One substituted function per execution. See ABI_MATRIX.md for replay commands."""
import argparse
from copy import copy
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sys
import tempfile

import compare as c
from fresh_native import original


# Pin the smoke cases by name so a missing symbol or a newly unsupported
# operation fails the smoke test. Keep the full research run separate.
QUICK = {
    ("arm64", "O0"): "consume joined ops_mul bytes_16 use_bytes15 fuzz_6008 fuzz_6009",
    ("arm64", "O2"): "recursive nested varlocal ops_smul send_packed fuzz_6009",
    ("x86_64", "O0"): "spill variable widen bytes_15 send_large fuzz_6011",
    ("x86_64", "O2"): "looped ops_mul use_bytes15 send_after7 send_large dispatch fuzz_6008",
}


def generate_cases(work, seed, count, paths=False):
    if paths:
        from abi_paths import generate
    else:
        from abi_random import generate
    directory = work / "random"
    directory.mkdir()
    sources, calls = zip(*(generate(i) for i in range(seed, seed + count)))
    (directory / "cases.c").write_text("\n".join(sources))
    harness = work / "random_workload.c"
    harness.write_text(f'''#include "harness.h"
typedef uint64_t Word;
static void workload(void) {{
    const Word edges[] = {{0,1,2,7,31,63,127,128,255,256,32767,65535,
                         UINT32_MAX,INT64_MAX,1ull << 63,UINT64_MAX}};
    for (unsigned i = 0; i < 112; ++i) {{
        Word a = i < 16 ? edges[i] : rnd(), b = rnd(), c = rnd();
        {chr(10).join(calls)}
    }}
}}
''')
    return harness


def fault_control(tool, address, case):
    """Change one printed effect. The result must still compile and disagree."""
    arch, level, name = case
    low, high = ("x0", "x1") if arch == "arm64" else ("rax", "rdx")
    lines = [dict(line) for line in tool.lines(address)]
    if name == "ops_mul":
        write = next(line for line in reversed(lines) if line["text"].strip().startswith(high + " = "))
        write["text"] = high + " = 0;"
    elif name == "use_bytes15":
        i = next(i for i, line in enumerate(lines) if f"({low}, {high}) = __call" in line["text"])
        lines.insert(i+1, dict(lines[i], ir="copy", text=f"{high} = {high} ^ 1ull;"))
    elif case == ("x86_64", "O2", "dispatch"):
        index = next(line for line in reversed(lines) if line["text"].strip().startswith("rcx = "))
        index["text"] = "rcx = 0;"
    elif case == ("x86_64", "O2", "send_after7"):
        store = next(line for line in lines if "memcpy((void *)(rsp + 8)" in line["text"])
        store["text"] = "memset((void *)(rsp + 8), 0, 16);"
    elif case == ("arm64", "O2", "fuzz_6009"):
        store = next(line for line in lines if "*(uint16_t *)(sp + 2) =" in line["text"])
        store["text"] = "*(uint16_t *)(sp + 2) = 0;"
    elif case == ("arm64", "O0", "fuzz_6008"):
        i = next(i for i, line in enumerate(lines) if "indirectResult" in line.get("call", {}))
        lines.insert(i, dict(lines[i], ir="copy", text="x1 = 0;"))
    else:
        return
    mutant = copy(tool)
    mutant.name = "fault"
    mutant.lines = lambda a: lines if a == address else tool.lines(a)
    return mutant


def check(work, spawn, group, p, expected, chosen, pool, quick):
    _, arch, level = p.name.rsplit("-", 2)
    facts, symbols = c.truth(p), c.truth_symbols(p)
    slot = hex(symbols["_harness_slot"])
    (p / "entry.s").write_text(c.ENTRY[arch])
    c.need(c.run("clang", "-arch", arch, "-c", p / "entry.s", "-o", p / "entry.o"))
    tool = c.Ghost(p / "program", arch, work)

    def substitute(item):
        address, f = item
        name = f["name"]
        row = {"group": group, "arch": arch, "level": level, "function": name, "address": hex(address)}
        if group == "random":
            row["seed"] = int(name.rsplit("_", 1)[1])
        if f["size"] < (4 if arch == "arm64" else 5) or tool.lines(address) is None:
            return dict(row, result="missing")
        row["status"] = tool.functions[address]["semantic"]["status"]
        if unknown := tool.unknown(address):
            return dict(row, result="unsupported", unknown=unknown)
        program = c.patched(p, facts, symbols, address, arch)
        run = c.attempt(tool, spawn, p, program, slot, address, arch, expected)
        if quick and run["matched"]:
            mutant = fault_control(tool, address, (arch, level, name))
            if mutant:
                bad = c.attempt(mutant, spawn, p, program, slot, address, arch, expected)
                assert bad.get("why") == "different output", (row, bad)
        return dict(row, result="matched" if run["matched"] else "wrong" if run["compiled"] else "compile_failed",
                    detail=run.get("why", run.get("error")))

    candidates = [(a, f) for a, f in facts["functions"].items() if f["name"] != "main"
                  and (not chosen or (arch, level, f["name"]) in chosen)]
    yield from pool.map(substitute, candidates)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--quick", action="store_true", help="require all smoke comparisons to match")
    parser.add_argument("--keep", type=Path, help="new directory in which to keep builds")
    parser.add_argument("--only", nargs=3, action="append", metavar=("ARCH", "OPT", "NAME"))
    parser.add_argument("--group", choices=("abi", "abi_extended", "random"))
    parser.add_argument("--paths", action="store_true", help="use the six control-flow and memory families with --group random")
    parser.add_argument("--seed", type=int, default=6000)
    parser.add_argument("--count", type=int, default=24)
    parser.add_argument("--jobs", type=int, choices=range(1, 9), default=2)
    args = parser.parse_args()
    if not __debug__ or args.seed < 0 or args.count < 1:
        parser.error("enable assertions and use a nonnegative seed and positive count")
    if args.paths and args.group != "random":
        parser.error("--paths requires --group random")
    chosen = {tuple(case) for case in args.only or []}
    if args.quick:
        if chosen or args.group or (args.seed, args.count) != (6000, 24):
            parser.error("--quick uses fixed cases")
        chosen = {(a, level, name) for (a, level), names in QUICK.items() for name in names.split()}
    seen = set()
    counts = Counter()
    c.SOURCES = {"abi": (None, None, None, ["cases"], []),
                 "abi_extended": (None, None, None, ["calls", "operations", "aggregate"], []),
                 "random": (None, None, None, ["cases"], ["-I", str(c.HERE)])}
    with tempfile.TemporaryDirectory() as folder, ThreadPoolExecutor(args.jobs) as pool:
        work = args.keep.resolve() if args.keep else Path(folder)
        if args.keep:
            work.mkdir()
        spawn = work / "spawn"
        c.need(c.run("clang", "-O1", c.HERE / "spawn.c", "-o", spawn))
        for group in ([args.group] if args.group else c.SOURCES):
            random = group == "random"
            workload = generate_cases(work, args.seed, args.count, args.paths) if random else None
            for arch in c.ARCHES:
                levels = [level for level in ("O0", "O1", "O2", "Os")
                          if not chosen or any((a, l) == (arch, level) for a, l, _ in chosen)]
                if not levels:
                    continue
                builds = {}
                for level in dict.fromkeys(["O0", "O2"] + levels):
                    p = c.build(work, work if random else c.HERE, group, arch, level, workload_source=workload)
                    expected = original(spawn, p)
                    if group == "abi":
                        assert len(expected.splitlines()) == 24 * 9
                    if builds and expected != builds["O0"][1]:
                        raise RuntimeError(f"original differs from O0 in {p.name}")
                    builds[level] = (p, expected)
                for level in levels:
                    results = list(check(work, spawn, group, *builds[level], chosen, pool, args.quick))
                    if group == "abi" and not chosen:
                        assert len(results) == 11
                    for row in results:
                        seen.add((arch, level, row["function"]))
                        if not args.quick or row["result"] != "matched":
                            print(json.dumps(row), flush=True)
                        counts[row["result"]] += 1
    if chosen:
        assert seen == chosen and sum(counts.values()) == len(chosen), (chosen - seen, counts)
    print(dict(counts), file=sys.stderr)
    if counts["wrong"] or counts["compile_failed"] or (args.quick and counts["matched"] != len(chosen)):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
