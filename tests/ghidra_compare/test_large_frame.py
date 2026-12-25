"""Check the native replay adapter's private frame, independently of source names."""
from pathlib import Path
import re
import subprocess
import tempfile

from compare import CARRIERS, Ghost, HERE, QUIET


def test_large_frame():
    for arch, sp in (("arm64", "sp"), ("x86_64", "rsp")):
        ghost = Ghost.__new__(Ghost)
        ghost.arch = arch
        ghost.functions = {0: {"semantic": {}}}
        lines = [{"ir": "variable", "text": f"uint64_t {sp} = in_{sp};"},
                 {"ir": "sub.u64", "text": f"{sp} = {sp} - 32768;", "stackOffset": -32768},
                 {"ir": "memory.store", "text": f"*(uint64_t *)({sp} - 96) = 37;", "stack": {"slot": -32864}},
                 {"ir": "return.u64", "text": f"return *(uint64_t *)({sp} - 96);"}]
        ghost.lines = lambda _: lines
        source = ghost.sources(0)[0]
        size = int(re.search(r"char frame\[(\d+)\]", source)[1])
        assert size >= 32768 + 512 + 128 and size % 16 == 0, size
        args = ", ".join("0" for _ in CARRIERS[arch])
        source += f"\nint main(void) {{ return recovered({args}) != 37; }}\n"
        with tempfile.TemporaryDirectory() as folder:
            exe = Path(folder) / "frame"
            # Leave the caller's check intact when corrupting the store.
            wrong = source.replace(" = 37;", " = 38;")
            for body, status in ((source, 0), (wrong, 1)):
                subprocess.run(["clang", "-arch", arch, "-O1", *QUIET, "-I", HERE, "-x", "c", "-", "-o", exe],
                               input=body, text=True, check=True)
                assert subprocess.run([exe]).returncode == status
        # A fixed slot can supply the depth even if the pointer is unknown.
        lines[1]["stackOffset"] = None
        assert int(re.search(r"char frame\[(\d+)\]", ghost.sources(0)[0])[1]) >= 32864 + 512
        # Do not turn an implausible offset into an oversized local allocation
        # or run it against an undersized array.
        lines[1]["stackOffset"] = -(1 << 62)
        assert "#error" in ghost.sources(0)[0]
        # Unreached code and positive offsets cannot inflate local storage.
        lines[1]["ir"] = "unreached"
        lines[2]["stack"]["slot"] = 64
        assert "char frame[16384]" in ghost.sources(0)[0]


if __name__ == "__main__":
    test_large_frame()
