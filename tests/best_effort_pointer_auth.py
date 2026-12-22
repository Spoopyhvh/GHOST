"""ARM64 pointer signing: registers, control flow and trust, against the ISA."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")

# instruction: printed text without its comment
EFFECTS = {
    **{f"{op}i{key}sp": f"x30 = __{op}i{key}sp(x30, sp);" for op in ("pac", "aut") for key in "ab"},
    **{f"{op}i{key}z": f"x30 = __{op}i{key}z(x30);" for op in ("pac", "aut") for key in "ab"},
    **{f"{op}i{key}1716": f"x17 = __{op}i{key}1716(x17, x16);" for op in ("pac", "aut") for key in "ab"},
    **{f"{op}{kind}{key} x1,x2": f"x1 = __{op}{kind}{key}64(x1, x2);"
       for op in ("pac", "aut") for kind in "id" for key in "ab"},
    **{f"{op}{kind}{key} x1,sp": f"x1 = __{op}{kind}{key}64(x1, sp);"
       for op in ("pac", "aut") for kind in "id" for key in "ab"},
    **{f"{op}{kind}z{key} x1": f"x1 = __{op}{kind}z{key}64(x1);"
       for op in ("pac", "aut") for kind in "id" for key in "ab"},
    "xpaci x1": "x1 = __xpaci64(x1);",
    "xpacd x1": "x1 = __xpacd64(x1);",
    "xpaclri": "x30 = __xpaclri(x30);",
    "pacga x1,x2,x3": "x1 = __pacga64(x2, x3);",
    "ldraa x1,[x2,#16]": "x1 = __ldraa(x2, 16);",
    "ldrab x1,[x2]": "x1 = __ldrab(x2, 0);",
    "ldraa x1,[x2,#16]!": "x1 = __ldraa(x2, 16);|x2 = x2 + 16;",
    "bti": "__bti();",
    "bti c": '__bti("c");',
    "bti j": '__bti("j");',
    "bti jc": '__bti("jc");',
}
FLOW = {"retaa": "return", "retab": "return", "eretaa": "return", "eretab": "return",
        "braa x8,x9": "jump", "brab x8,sp": "jump", "braaz x8": "jump", "brabz x8": "jump",
        "blraa x8,x9": "call", "blrab x8,sp": "call", "blraaz x8": "call", "blrabz x8": "call"}


def analyze(tmp, functions):
    asm, obj = tmp / "in.s", tmp / "in.o"
    asm.write_text(".p2align 2\n" + "".join(f".globl _{n}\n_{n}: {body}\n" for n, body in functions.items()))
    subprocess.run(["clang", "-arch", "arm64e", "-c", asm, "-o", obj], check=True, timeout=60)
    out = subprocess.run([CLI, obj, "--best-effort"], check=True, capture_output=True, timeout=60).stdout
    report = json.loads(out)
    return report, {f["name"][1:]: f for f in report["functions"]}


def body(function):
    assert function["semantic"]["status"] == "partial", function["name"]
    return [l for l in function["semantic"]["bestEffort"]["lines"] if l["ir"] != "variable"]


def bare(line):
    return re.sub(r" ?/\*.*?\*/", "", line["text"]).strip()


with tempfile.TemporaryDirectory(prefix="ghost-pointer-auth-") as folder:
    tmp = Path(folder)
    # Every other register survives: x19 is set first and folded afterwards.
    # A clobber of everything would lose it.
    names = {f"e{n}": key for n, key in enumerate(EFFECTS)}
    _, fns = analyze(tmp, {n: f"mov x19,#7\n {key}\n add x0,x19,#1\n ret" for n, key in names.items()})
    for n, key in names.items():
        rows = body(fns[n])
        middle = [l for l in rows if l["address"] == rows[1]["address"]]
        assert "|".join(bare(l) for l in middle) == EFFECTS[key], (key, [bare(l) for l in rows])
        assert middle[0]["confidence"] == "unverified", key
        assert ("can trap" in middle[0]["text"]) == key.startswith(("aut", "ldra")), (key, middle[0]["text"])
        assert bare(rows[-1]) == "return 8ull;" and rows[-1]["confidence"] == "modeled", (key, bare(rows[-1]))

    names = {f"f{n}": key for n, key in enumerate(FLOW)}
    report, fns = analyze(tmp, {n: f"mov x8,#7\n mov x19,#9\n {key}\n mov x0,x19\n ret" for n, key in names.items()})
    flow = {i["address"]: i["flow"] for i in report["instructions"]}
    for n, key in names.items():
        rows, at = body(fns[n]), hex(int(fns[n]["address"], 16) + 8)
        assert flow[at] == FLOW[key], (key, flow[at])
        text = "\n".join(l["text"] for l in rows)
        assert "can trap" in next(l["text"] for l in rows if l["address"] == at), text
        after = next(l for l in rows if int(l["address"], 16) > int(at, 16))
        if FLOW[key] == "call":
            call = next(l["call"] for l in rows if "call" in l)
            assert call["convention"] == "Apple ARM64" and "x19" in call["kept"], text
            assert f"__call_indirect({key.split(' ')[1].replace(',', ', ')})(" in text, text
            assert after["confidence"] == "inferred" and "9" in after["text"], text
        elif key.startswith("br"):
            assert "indirect target unresolved" in text, text
            # The jump may reach any block, but it never simply falls through.
            assert "goto block_1" not in text and "__cond_" not in text, text
        else:
            assert after["ir"] == "unreached", text

    # A signed frame keeps its offsets. The return address is never presented
    # as unchanged while the saved copy is not proven intact.
    _, fns = analyze(tmp, {"frame": "pacibsp\n sub sp,sp,#32\n stp x29,x30,[sp,#16]\n add x29,sp,#16\n bl _ext\n"
                                    " ldp x29,x30,[sp,#16]\n add sp,sp,#32\n retab"})
    rows = body(fns["frame"])
    assert [l["stackOffset"] for l in rows if bare(l).startswith("sp = ")] == [-32, 0]
    assert all(l["confidence"] == "unverified" for l in rows if "x30" in bare(l).split(" = ")[0]), rows
    assert bare(rows[-1]) == "return x0;" and "retab" in rows[-1]["text"], rows[-1]
print(f"PASS pointer signing: {len(EFFECTS)} register effects, {len(FLOW)} control transfers, signed frame offsets")
