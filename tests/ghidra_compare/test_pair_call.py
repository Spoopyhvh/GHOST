"""Execute a two-register return through the same adapter as recovered code."""
from pathlib import Path
import subprocess
import tempfile

from compare import Ghost, HERE, QUIET


def test_pair_call():
    for arch, low, high, op in [("arm64", "x0", "x1", "bl"), ("x86_64", "rax", "rdx", "call")]:
        ghost = Ghost.__new__(Ghost)
        ghost.arch = arch
        ghost.functions = {0: {"semantic": {}}}
        lines = [f"uint64_t {low} = 0;", f"uint64_t {high} = 0;",
                 f"({low}, {high}, flags) = __call(); /* {op} 0x1234; imported ___multi3; */",
                 f"return {low} == 23 && {high} == 29;"]
        ghost.lines = lambda _: [{"ir": "test", "text": line} for line in lines]
        body = ghost.sources(0)[0]
        lines[2] = lines[2].replace("___multi3", "_ordinary")
        assert "uint128_t" not in ghost.sources(0)[0]
        source = 'unsigned __int128 both(void);\n' + body.replace("0x1234ull", "both") + """
__uint128_t both(void) { return ((__uint128_t)29 << 64) | 23; }
int main(void) {
    return !recovered(0, 0, 0, 0, 0, 0 EXTRA);
}
""".replace("EXTRA", ", 0, 0" if arch == "arm64" else "")
        with tempfile.TemporaryDirectory() as folder:
            exe = Path(folder) / "pair"
            subprocess.run(["clang", "-arch", arch, "-O1", *QUIET, "-I", HERE, "-x", "c", "-", "-o", exe],
                           input=source, text=True, check=True)
            subprocess.run([exe], check=True)


if __name__ == "__main__":
    test_pair_call()
