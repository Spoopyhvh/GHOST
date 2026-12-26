"""Supplementary direct calls for the four previously unobserved libfort O0 builds."""
import argparse
from pathlib import Path
import tempfile

import compare as c
from fresh_native import original


def exercise(work, images, spawn, arch):
    key = f"fort-{arch}-O0"
    p = work / key
    p.mkdir()
    for name in ("full", "full.dSYM", "program"):
        (p / name).symlink_to((images / key / name).resolve())
    facts, symbols = c.truth(p), c.truth_symbols(p)
    names = ("utf8lwrcodepoint", "utf8uprcodepoint")
    lower, upper = [symbols["_" + name] for name in names]
    harness = p / "check.c"
    harness.write_text(f'''#include "harness.h"
typedef int32_t (*Convert)(int32_t);
static void workload(void) {{
    Convert lower = (Convert){lower}ull, upper = (Convert){upper}ull;
    for (int32_t i = 0; i < 65536; ++i)
        printf("%d %d\\n", lower(i), upper(i));
    printf("%d %d\\n", lower(0x10000), upper(0x10000));
    printf("%d %d\\n", lower(0x10ffff), upper(0x10ffff));
}}
''')
    c.need(c.run("clang", "-arch", arch, "-O1", "-I", c.HERE, "-dynamiclib", harness, "-o", p / "harness.dylib"))
    (p / "entry.s").write_text(c.ENTRY[arch])
    c.need(c.run("clang", "-arch", arch, "-c", p / "entry.s", "-o", p / "entry.o"))
    tool = c.Ghost(p / "program", arch, work)
    expected = original(spawn, p)
    assert len(expected.splitlines()) == 65538
    slot = hex(symbols["_harness_slot"])
    for name, address in zip(names, (lower, upper)):
        assert tool.functions[address]["semantic"]["status"] == "modeled"
        program = c.patched(p, facts, symbols, address, arch)
        for ctrl in ("one", "zero"):
            status, output, _ = c.execute(spawn, p, program, slot, ctrl)
            assert status == 0 and output != expected
        run = c.attempt(tool, spawn, p, program, slot, address, arch, expected)
        assert run["matched"], (arch, name, run)
        for _ in range(7):
            status, output, notes = c.execute(spawn, p, program, slot, p / f"GHOST-{address:x}.dylib")
            assert (status, output) == (0, expected) and "calls 65538" in notes, (arch, name, notes)
        print(key, name, hex(address), "matched 8 runs of 65538 calls", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("images", type=Path, help="directory containing both original fort-ARCH-O0 builds")
    args = parser.parse_args()
    if not __debug__:
        parser.error("enable assertions")
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        spawn = work / "spawn"
        c.need(c.run("clang", "-O1", c.HERE / "spawn.c", "-o", spawn))
        for arch in c.ARCHES:
            exercise(work, args.images, spawn, arch)
