"""A terminal trap can compile but can never return successfully."""
from pathlib import Path
import subprocess
import tempfile

from compare import Ghost, HERE, QUIET


def test_trap():
    for arch, mnemonic in (("arm64", "brk #1"), ("x86_64", "ud2")):
        ghost = Ghost.__new__(Ghost)
        ghost.arch = arch
        ghost.functions = {0: {"semantic": {}}}
        trap = {"ir": "leave.trap", "text": f"__trap(); /* {mnemonic} */"}
        ghost.lines = lambda _: [trap]
        assert ghost.unknown(0) == []
        body = ghost.sources(0)[0]
        for other in ("leave.jump", "unknown.intrinsic"):
            trap["ir"] = other
            assert ghost.unknown(0) == ["__trap"]
        with tempfile.TemporaryDirectory() as folder:
            exe = Path(folder) / "trap"
            source = body + """
#include <signal.h>
static void stopped(int n) { _Exit(42); }
int main(void) {
    signal(SIGILL, stopped);
    signal(SIGTRAP, stopped);
    recovered(0, 0, 0, 0, 0, 0 EXTRA);
    return 0;
}
""".replace("EXTRA", ", 0, 0" if arch == "arm64" else "")
            subprocess.run(["clang", "-arch", arch, "-O1", *QUIET, "-I", HERE, "-x", "c", "-", "-o", exe],
                           input=source, text=True, check=True)
            assert subprocess.run([exe]).returncode == 42


if __name__ == "__main__":
    test_trap()
