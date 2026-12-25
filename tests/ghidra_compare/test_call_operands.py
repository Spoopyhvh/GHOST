"""Exercise printed address components and local pair consumption on real ABIs."""
from pathlib import Path
import subprocess
import tempfile

from compare import Ghost, HERE, QUIET


def render(arch, rows):
    ghost = Ghost.__new__(Ghost)
    ghost.arch = arch
    ghost.functions = {0: {"semantic": {"status": "partial"}}, 0x1234: {}}
    ghost.lines = lambda _: [{"ir": "test", "text": s} for s in rows]
    return ghost.sources(0)[0]


def execute(arch, source):
    with tempfile.TemporaryDirectory() as folder:
        exe = Path(folder) / "check"
        subprocess.run(["clang", "-arch", arch, "-O1", *QUIET, "-I", HERE, "-x", "c", "-", "-o", exe],
                       input=source, text=True, check=True)
        return subprocess.run([exe]).returncode


def indexed():
    rows = ["uint64_t rax = in_rdi;", "uint64_t rcx = in_rsi;",
            "rax = __call_indirect(rax, rcx, 8)();", "return rax;"]
    main = """
static uint64_t miss(void) { return 2; }
static uint64_t hit(void) { return 3; }
int main(void) {
    uint64_t (*table[])(void) = {miss, miss, hit};
    return recovered((uintptr_t)table, 8, 0, 0, 0, 0) != 3;
}
"""
    assert execute("x86_64", render("x86_64", rows) + main) == 0
    rows[2] = rows[2].replace(", 8)", ", 0)")
    assert execute("x86_64", render("x86_64", rows) + main) == 1
    rows[2] = rows[2].replace("rcx,", "rcx * 3,")
    assert "__call_indirect" in render("x86_64", rows)


def select(arch, low, high, call, extra):
    rows = [f"uint64_t {low} = 0;", f"uint64_t {high} = 0;",
            f"({low}, {high}) = __call(); /* {call} 0x1234; */",
            f"uint64_t selected = {low} == 23 ? 3 : 5;", f"return ({low} ^ {high}) + selected;"]

    def run():
        body = render(arch, rows).replace("0x1234ull", "both")
        return execute(arch, "unsigned __int128 both(void);\n" + body + """
uint128_t both(void) { return ((uint128_t)29 << 64) | 23; }
int main(void) { return recovered(0,0,0,0,0,0 EXTRA) != ((23 ^ 29) + 3); }
""".replace("EXTRA", extra))

    assert run() == 0
    rows.insert(-1, f"{high} = {high} ^ 1;")
    assert run() == 1
    rows.insert(3, "block_1:")
    assert "uint128_t pair" not in render(arch, rows)


if __name__ == "__main__":
    indexed()
    select("arm64", "x0", "x1", "bl", ",0,0")
    select("x86_64", "rax", "rdx", "call", "")
    print("PASS indexed call offsets, pair results across conditional selects and damaged operands")
