"""Replay the low word of every integer argument and detect swapped inputs."""
from pathlib import Path
import subprocess
import tempfile

from compare import Ghost, HERE, QUIET


def test_word_arguments():
    for arch, names in (("arm64", [f"w{i}" for i in range(8)]),
                        ("x86_64", ["edi", "esi", "edx", "ecx", "r8d", "r9d"])):
        g = Ghost.__new__(Ghost)
        g.arch = arch
        g.functions = {0: {"semantic": {"status": "modeled", "inputs": names}}}
        lines = [{"ir": "variable", "text": f"uint32_t {n} = in_{n};"} for n in names]
        result = " + ".join(f"{n} * {i+1}u" for i, n in enumerate(names))
        lines.append({"ir": "return.u32", "text": f"return {result};"})
        g.lines = lambda _: lines
        values = [0x1122334480000001 + i for i in range(len(names))]
        expected = sum((i + 1) * n for i, n in enumerate(values)) & 0xffffffff
        args = ", ".join(hex(n) + "ull" for n in values)
        driver = f"int main(void) {{ return recovered({args}) != {expected}ull; }}"
        with tempfile.TemporaryDirectory() as tmp:
            exe = Path(tmp) / "words"
            for wrong in (False, True):
                if wrong:
                    lines[-1]["text"] = lines[-1]["text"].replace(names[0], names[1])
                body, = g.sources(0)
                subprocess.run(["clang", "-arch", arch, *QUIET, "-O1", "-I", HERE, "-x", "c",
                                "-", "-o", exe], input=body + driver, text=True, check=True)
                assert subprocess.run([exe]).returncode == int(wrong), (arch, wrong)


if __name__ == "__main__":
    test_word_arguments()
    print("PASS low-word argument replay and wrong-input controls on both architectures")
