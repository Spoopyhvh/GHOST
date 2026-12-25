"""Distinguish a hung replacement from a child that returns 97."""
import subprocess
import tempfile
from pathlib import Path

from compare import HERE, execute


def test_watchdog():
    with tempfile.TemporaryDirectory() as folder:
        p = Path(folder)
        spawn = p / "spawn"
        # Use a short deadline for this test only.
        source = (HERE / "spawn.c").read_text().replace("alarm(8)", "alarm(1)")
        subprocess.run(["clang", "-x", "c", "-", "-o", spawn], input=source, text=True, check=True)
        subprocess.run(["clang", "-dynamiclib", "-x", "c", "-", "-o", p / "harness.dylib"],
                       input="int dummy;", text=True, check=True)
        for body, expected in [("return 97;", 97), ("for (;;) pause();", "timeout")]:
            program = p / "child"
            subprocess.run(["clang", "-x", "c", "-", "-o", program],
                           input=f"#include <unistd.h>\nint main(void) {{ {body} }}", text=True, check=True)
            status, _, notes = execute(spawn, p, program)
            assert status == expected, (status, notes)


if __name__ == "__main__":
    test_watchdog()
