"""The second word can be selected, updated on a path, or forwarded unchanged."""
from pathlib import Path
import tempfile

import abi_matrix
import compare as c
from fresh_native import original


def check(work, spawn, workload, arch):
    p = c.build(work, work, "random", arch, "O2", workload_source=workload)
    (p / "entry.s").write_text(c.ENTRY[arch])
    c.need(c.run("clang", "-arch", arch, "-c", p / "entry.s", "-o", p / "entry.o"))
    expected = original(spawn, p)
    facts, symbols = c.truth(p), c.truth_symbols(p)
    address, slot = symbols["_aux_8405"], hex(symbols["_harness_slot"])
    tool = c.Ghost(p / "program", arch, work)
    program = c.patched(p, facts, symbols, address, arch)
    assert c.attempt(tool, spawn, p, program, slot, address, arch, expected)["matched"]

    # Keep the expression executable and alter only the high result writes.
    high = "x1" if arch == "arm64" else "rdx"
    writes = [l for l in tool.lines(address) if l["text"].strip().startswith(high + " = ")]
    assert writes
    for line in writes:
        line["text"] = high + " = 0;"
    bad = c.attempt(tool, spawn, p, program, slot, address, arch, expected)
    assert bad.get("why") == "different output", bad


if __name__ == "__main__":
    c.SOURCES = {"random": (None, None, None, ["cases"], ["-I", str(c.HERE)])}
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        workload = abi_matrix.generate_cases(work, 8405, 1, paths=True)
        spawn = work / "spawn"
        c.need(c.run("clang", "-O1", c.HERE / "spawn.c", "-o", spawn))
        for arch in c.ARCHES:
            check(work, spawn, workload, arch)
    print("PASS selected, forwarded and damaged high words of native pairs")
