"""Replay only the stack copy evidenced by a caller and its direct callee."""
from pathlib import Path
import tempfile

import abi_matrix
import compare as c
from fresh_native import original


def check(work, spawn, workload, level, seed, width, size):
    arch = "x86_64"
    p = c.build(work, work, "random", arch, level, workload_source=workload)
    (p / "entry.s").write_text(c.ENTRY[arch])
    c.need(c.run("clang", "-arch", arch, "-c", p / "entry.s", "-o", p / "entry.o"))
    expected = original(spawn, p)
    facts, symbols = c.truth(p), c.truth_symbols(p)
    a, slot = symbols[f"_fuzz_{seed}"], hex(symbols["_harness_slot"])
    tool = c.Ghost(p / "program", arch, work)
    program = c.patched(p, facts, symbols, a, arch)
    row, = [l for l in tool.lines(a) if "call" in l]
    slots = row["call"]["stackArguments"]
    assert row["confidence"] == "unverified"
    assert [(s["offset"], s["bytes"]) for s in slots] == [(i, width) for i in range(0, size, width)]
    assert all(s["confidence"] == "inferred" and s["evidence"] == "possible"
               and "contiguous frame copy" in s["reason"] for s in slots)
    assert not tool.unknown(a)
    result = c.attempt(tool, spawn, p, program, slot, a, arch, expected)
    assert result["matched"], result

    # Duplicate a later chunk in place of the first. A wrong but executable
    # copy must still change the output even with the original code present.
    row["text"] = row["text"].replace("*(uint%d_t *)(rsp)" % (8 * width),
                                      "*(uint%d_t *)(rsp + %d)" % (8 * width, width))
    wrong = c.attempt(tool, spawn, p, program, slot, a, arch, expected)
    assert wrong.get("why") == "different output", wrong

    row["call"]["missingStackArguments"] = {"confidence": "inferred"}
    assert tool.unknown(a) == ["__missing_stack_arguments"]
    assert tool.sources(a) == ["#error missing stack arguments\n"]


if __name__ == "__main__":
    c.SOURCES = {"random": (None, None, None, ["cases"], ["-I", str(c.HERE)])}
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        spawn = work / "spawn"
        c.need(c.run("clang", "-O1", c.HERE / "spawn.c", "-o", spawn))
        for level, seed, width, size in (("O0", 8437, 8, 32), ("O2", 8413, 16, 48)):
            folder = work / level
            folder.mkdir()
            workload = abi_matrix.generate_cases(folder, seed, 1, paths=True)
            check(folder, spawn, workload, level, seed, width, size)
    print("PASS scalar and vector stack copies, changed chunks and missing-argument refusals")
