"""FEAT_PAuth_LR: encodings from LLVM, effects from Arm's A64 reference (2026-03).

Capstone 5.0.6 decodes none of these except PACM, which it prints as a hint.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
# llvm/test/MC/Disassembler/AArch64/armv9.5a-pauthlr.txt: bytes, text.
LLVM = """fea3c1da paciasppc|fea7c1da pacibsppc|fe83c1da pacnbiasppc|fe87c1da pacnbibsppc
9f0080f3 autiasppc -16|bf00a0f3 autibsppc -20|1f00a0f3 autibsppc 0|ffffbff3 autibsppc -262140
1e90c1da autiasppcr x0|3e94c1da autibsppcr x1|fe93c1da autiasppcr xzr|fe97c1da autibsppcr xzr
fe8bc1da pacia171615|fe8fc1da pacib171615|febbc1da autia171615|febfc1da autib171615
bf010055 retaasppc -52|df012055 retabsppc -56|1f000055 retaasppc 0|ffff1f55 retaasppc -262140
e20b5fd6 retaasppcr x2|e30f5fd6 retabsppcr x3|ff2403d5 pacm"""
CASES = [tuple(c.split(" ", 1)) for c in LLVM.replace("\n", "|").split("|")]
# Neighbouring words that are other instructions, or none at all.
OTHERS = {"ff0b5fd6": "retaa", "ff0f5fd6": "retab", "7f2303d5": "pacibsp", "ff2303d5": "autibsp",
          "fda7c1da": None, "dea7c1da": None, "1e98c1da": None, "1f00c0f3": None, "1f004055": None,
          "1e00a0f3": None}


def analyze(tmp, text):
    (tmp / "in.s").write_text(text)
    subprocess.run(["clang", "-arch", "arm64e", "-c", tmp / "in.s", "-o", tmp / "in.o"], check=True, timeout=60)
    r = json.loads(subprocess.run([CLI, tmp / "in.o", "--best-effort"],
                                  check=True, capture_output=True, timeout=60).stdout)
    return r, {f["name"][1:]: f for f in r["functions"]}


def word(data):
    return ".long 0x" + bytes.fromhex(data)[::-1].hex()


def body(f):
    assert f["semantic"]["status"] == "partial", f["name"]
    return [l for l in f["semantic"]["bestEffort"]["lines"] if l["ir"] != "variable"]


def bare(line):
    return re.sub(r" ?/\*.*?\*/", "", line["text"]).strip()


with tempfile.TemporaryDirectory(prefix="ghost-pauth-lr-") as folder:
    tmp = Path(folder)
    # x15 to x17 hold known values, x19 must survive, x0 to x3 are arguments.
    text = ".p2align 2\n" + "".join(
        f".globl _c{n}\n_c{n}: mov x19,#7\n {word(data)}\n add x0,x19,#1\n ret\n"
        for n, (data, _) in enumerate(CASES))
    r, fns = analyze(tmp, text)
    rows = {i["address"]: i for i in r["instructions"]}
    for n, (data, want) in enumerate(CASES):
        at = int(fns[f"c{n}"]["address"], 16) + 4
        row = rows[hex(at)]
        name, _, operand = want.partition(" ")
        pcrel = name.endswith("sppc") and operand
        shown = "#" + hex(at + int(operand) & 2**64 - 1) if pcrel else operand
        assert (row["mnemonic"], row["operands"], row["size"], row["bytes"]) == (name, shown, 4, data), (want, row)
        lines = body(fns[f"c{n}"])
        mine = [l for l in lines if l["address"] == hex(at)]
        rest = [l for l in lines if int(l["address"], 16) > at]
        if name.startswith("ret"):
            # The path ends: nothing after it runs, and LR is not written.
            assert row["flow"] == "return" and row["writes"] == [], row
            assert bare(mine[0]) == "return x0;" and "can trap" in mine[0]["text"], mine
            assert rest and all(l["ir"] == "unreached" for l in rest), rest
            assert set(row["reads"]) == {"lr", "sp"} | ({operand} if operand[:1] == "x" else set()), row
            continue
        second = str(at + int(operand)) if pcrel else "0" if operand == "xzr" else operand
        extra = f", {second}" if second else ""
        effect = ("__pacm();" if name == "pacm"
                  else f"x17 = __{name}(x17, x16, x15);" if "1716" in name
                  else f"x30 = __{name}(x30, sp{extra});")
        text = [bare(l) for l in mine]
        if pcrel:  # Large numbers print in hexadecimal.
            text = [re.sub(r"-?0x[0-9a-f]+", lambda m: str(int(m[0], 16)), t) for t in text]
        assert text == [effect], (want, mine)
        assert row["flow"] == "next" and mine[0]["confidence"] == "unverified", (want, mine)
        assert ("can trap" in mine[0]["text"]) == name.startswith("aut"), mine
        assert bare(rest[-1]) == "return 8ull;" and rest[-1]["confidence"] == "modeled", (want, rest)

    r, _ = analyze(tmp, ".p2align 2\n_f:\n" + "".join(f" {word(d)}\n" for d in OTHERS))
    got = {i["bytes"]: i["mnemonic"] for i in r["instructions"]}
    assert got == {d: m or ".unknown" for d, m in OTHERS.items()}, got

    # After PACM the next instruction may read X16, or X15 for the 1716 forms.
    # The definition must stay, and a matching pair is not called restored.
    sign, check = word("fea7c1da"), word("ff2403d5")
    _, fns = analyze(tmp, f""".p2align 2
_plain: pacibsp
 mov x16,#5
 autibsp
 ret
_flagged: {check}
 pacibsp
 mov x16,#5
 {check}
 autibsp
 ret
_flaggedreturn: {check}
 pacibsp
 mov x16,#5
 {check}
 retab
_fixed: mov x15,#5
 {check}
 autib1716
 mov x0,x17
 ret
_register: {sign}
 mov x5,#5
 {word("e50f5fd6")}
_frame: {sign}
 stp x29,x30,[sp,#-32]!
 mov x29,sp
 bl _ext
 ldp x29,x30,[sp],#32
 {word("bf00a0f3")}
 ret
""")
    find = lambda f, s: next(l for l in body(fns[f]) if s in l["text"])
    assert "restores the return address" in find("plain", "__autibsp")["text"]
    assert not any(bare(l).startswith("x16") for l in body(fns["plain"]))
    auth = find("flagged", "__autibsp")
    assert bare(auth) == "x30 = __autibsp(x30, sp, x16);" and auth["confidence"] == "unverified", auth
    assert "restores" not in auth["text"] and find("flagged", "x16 = 5")
    assert find("flaggedreturn", "x16 = 5") and find("register", "x5 = 5")
    assert bare(find("fixed", "__autib1716")) == "x17 = __autib1716(x17, x16, x15);"
    frame = body(fns["frame"])
    assert [l["stackOffset"] for l in frame if bare(l).startswith("sp = ")] == [-32, 0]
    assert all(l["confidence"] == "unverified" for l in frame if bare(l).startswith("x30 = ")), frame
    assert any("entry value of x29" in l["text"] for l in frame), frame
print(f"PASS PAuth_LR: {len(CASES)} LLVM encodings, {len(OTHERS)} neighbouring words, PACM modifiers, signed frame")
