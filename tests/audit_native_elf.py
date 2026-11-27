"""Compare independent Mach-O and ELF object metadata, decoding and arithmetic with LLVM and C."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "fixtures/audit_native.c"


def run(*args):
    return subprocess.check_output(args, text=True, timeout=20)


def audit(cli):
    rows = []
    values = ["0", "1", "0x7fffffff", "0x80000000", "0xffffffff", "0x100000000",
              "0x7fffffffffffffff", "0x8000000000000000", "0xffffffffffffffed",
              "0xffffffffffffffee", "0xffffffffffffffff"]
    with tempfile.TemporaryDirectory() as folder:
        directory = Path(folder)
        for triple in ("aarch64_be-linux-gnu", "aarch64-linux-gnu", "x86_64-linux-gnu",
                       "arm64-apple-macos14", "x86_64-apple-macos14"):
            macho = "apple" in triple
            symbol = "_audit_adjust" if macho else "audit_adjust"
            obj = directory / "fixture.o"
            run("clang", "-target", triple, "-O2", "-fomit-frame-pointer", "-c", SOURCE, "-o", obj)
            disassembly = run("xcrun", "llvm-objdump", "-d", "--no-show-raw-insn", obj)
            expected = [(int(address, 16), name.removesuffix("q") if triple.startswith("x86") else name)
                        for address, name in re.findall(r"^\s*([\da-f]+):\s+([a-z]\w*)", disassembly, re.M)]
            assert expected and expected[0][0] == 0 and expected[-1][1] == "ret"
            nm = run("xcrun", "llvm-nm", "-n", obj)
            assert re.search(rf"^0+ T {symbol}$", nm, re.M)
            if macho:
                assert re.search(r"^0+4 A _audit_token$", nm, re.M)
            else:
                assert re.search(r"^0+ D audit_counter$", nm, re.M)
            image = json.loads(run(cli, obj))
            actual = [(int(i["address"], 16), i["mnemonic"]) for i in image["instructions"]]
            funcs = [fn["name"] for fn in image["functions"]]
            assert image["info"]["endianness"] == ("big" if "_be" in triple else "little")
            fn = image["functions"][0] if len(funcs) == 1 else None
            checked = 0
            if fn and fn["semantic"]["status"] == "modeled":
                sem = fn["semantic"]
                native = directory / "oracle.c"
                args = ", ".join("uint64_t in_" + r for r in sem["inputs"])
                assert len(sem["inputs"]) == 1
                native.write_text("\n".join([
                    "#include <stdint.h>", "extern uint64_t audit_adjust(uint64_t);",
                    f"static uint64_t lifted({args}) {{", *[l["text"] for l in sem["lines"]], "}",
                    "int main(void) {",
                    "  const uint64_t samples[] = {" + ", ".join(v+"ULL" for v in values) + "};",
                    "  for (unsigned i = 0; i < sizeof(samples)/sizeof(samples[0]); ++i) {",
                    "    uint64_t x = samples[i];",
                    "    if (lifted(x) != audit_adjust(x) || lifted(x) != x + UINT64_C(19)) return 1;",
                    "  }", "  return 0;", "}", ""
                ]))
                exe = directory / "oracle"
                run("clang", "-O2", "-fsanitize=undefined", native, SOURCE, "-o", exe)
                run(exe)
                checked = len(values)
            rows.append(dict(target=triple, reference=expected, decoded=actual, functions=funcs,
                             referencedFunction=symbol, nativeReferenceComparisons=checked,
                             passed=bool(actual == expected and funcs == [symbol] and checked)))
    return rows


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--cli", default=os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI"))
    rows = audit(p.parse_args().cli)
    print(json.dumps(rows, indent=2))
    raise SystemExit(0 if all(r["passed"] for r in rows) else 1)
