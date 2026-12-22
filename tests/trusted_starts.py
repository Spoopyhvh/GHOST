"""Decoding restarts at every start that the linker, compiler or a typed symbol states."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
NEXT = " pushq %rbp\n movq %rsp,%rbp\n movl $7,%eax\n popq %rbp\n retq\n"
# Everything between _first and the listed _second. In each case the last byte
# and the prologue of _second form one valid instruction.
RESTART = {
    "return, zero": " retq\n .byte 0\n",
    "call, zero": " callq _stops\n .byte 0\n",
    "call, nonzero": " callq _stops\n .byte 0xff\n",
    "jump, table": " jmp _stops\n .long 0xffffffb4\n .long 0xffffffc9\n",
    "trap, nonzero": " ud2\n .byte 0x81\n",
    "return, 7 zeros": " retq\n .byte 0,0,0,0,0,0,0\n",
}
KEPT = {
    "falls through": (" nop\n .byte 0\n", "falls through"),
    "prefix": (" retq\n .byte 0x41\n", "prefixes"),
}


def run(*args):
    return subprocess.run([str(a) for a in args], check=True, capture_output=True, text=True, timeout=60).stdout


def link(tmp, arch, text, *flags):
    (tmp / "in.s").write_text(text)
    run("clang", "-arch", arch, "-dynamiclib", tmp / "in.s", "-o", tmp / "in.dylib", *flags)
    return tmp / "in.dylib"


def analyze(path):
    r = json.loads(run(CLI, path, "--best-effort"))
    spans = [(int(i["address"], 16), i["size"]) for i in r["instructions"]]
    assert all(a + n <= b for (a, n), (b, _) in zip(spans, spans[1:]))
    rows = {i["address"]: i for i in r["instructions"]}
    for f in r["functions"]:  # An unread first instruction proves nothing.
        lines = f["semantic"].get("bestEffort", {}).get("lines", []) + f["semantic"].get("lines", [])
        if rows[f["address"]]["mnemonic"] == ".unknown":
            assert f["semantic"]["status"] == "partial"
            assert not any(l.get("confidence") == "modeled" and l["ir"] not in ("variable", "label") for l in lines), f["name"]
        if "listedStart" in f:
            assert not lines and f["listedStart"]["note"] == "listed start, no valid code", f["name"]
    return r, rows, {f["name"]: f for f in r["functions"]}


def program(middle, after=NEXT):
    return (f".text\n.globl _first\n_first:\n movl $1,%eax\n{middle}.globl _second\n_second:\n{after}"
            ".globl _stops\n_stops:\n movl $2,%eax\n retq\n")


with tempfile.TemporaryDirectory(prefix="ghost-trusted-starts-") as folder:
    tmp = Path(folder)
    for name, middle in RESTART.items():
        r, rows, found = analyze(link(tmp, "x86_64", program(middle)))
        second = found["_second"]
        assert rows[second["address"]]["mnemonic"] == "push" and second["semantic"]["ir"][0]["decoded"] == "push", name
        assert found["_first"]["end"] == second["address"] and r["crossedStarts"] == [], name
    for name, (middle, reason) in KEPT.items():
        r, rows, found = analyze(link(tmp, "x86_64", program(middle, " movl $0x12345678,%eax\n retq\n")))
        assert "_second" not in found and len(r["crossedStarts"]) == 1, name
        x = r["crossedStarts"][0]
        start, at = int(x["start"], 16), int(x["instruction"], 16)
        assert at < start < at + rows[x["instruction"]]["size"] and reason in x["reason"], (name, x)
        assert int(found["_first"]["end"], 16) <= at, name

    # A listed start that holds only zeros stays in the report.
    text = program(" retq\n .globl _empty\n_empty:\n .byte 0,0\n")
    r, rows, found = analyze(link(tmp, "x86_64", text))
    empty = found["_empty"]
    assert empty["listedStart"]["reason"].startswith("only zero bytes") and empty["semantic"]["bestEffort"]["status"] == "unavailable"
    assert empty["end"] == found["_second"]["address"] and rows[empty["address"]]["bytes"] == "0000"
    assert found["_first"]["end"] == empty["address"] and "listedStart" not in found["_second"]

    # Unwind information alone is enough: no symbol, no LC_FUNCTION_STARTS.
    text = (".text\n.globl _first\n_first:\n movl $1,%eax\n callq _stops\n .byte 0\n_second:\n .cfi_startproc\n pushq %rbp\n"
            " .cfi_def_cfa_offset 16\n .cfi_offset %rbp,-16\n movq %rsp,%rbp\n .cfi_def_cfa_register %rbp\n popq %rbp\n retq\n .cfi_endproc\n"
            ".globl _stops\n_stops:\n retq\n")
    lib = link(tmp, "x86_64", text, "-Wl,-no_function_starts")
    run("strip", "-x", lib)
    r, rows, found = analyze(lib)
    second = [f for f in found.values() if f["provenance"] == "unwind information"]
    assert len(second) == 1 and rows[second[0]["address"]]["mnemonic"] == "push", list(found)

    # ELF typed symbols.
    (tmp / "in.s").write_text(".text\n.globl first\n.type first,@function\nfirst: call stops\n .byte 0\n"
                              ".type second,@function\nsecond: push %rbp\n mov %rsp,%rbp\n pop %rbp\n ret\n")
    run("clang", "-target", "x86_64-linux-gnu", "-c", tmp / "in.s", "-o", tmp / "in.o")
    r, rows, found = analyze(tmp / "in.o")
    assert rows[found["second"]["address"]]["mnemonic"] == "push" and not r["crossedStarts"]

    # ARM64 cannot lose alignment. An undecodable first word (PACIBSPPC) is one
    # unknown instruction, not a missing function.
    r, rows, found = analyze(link(tmp, "arm64", ".text\n.p2align 2\n.globl _first\n_first:\n .long 0xdac1a7fe\n mov w0,#1\n ret\n"
                                  ".globl _empty\n_empty:\n .long 0\n.globl _second\n_second:\n mov w0,#7\n ret\n"))
    assert "listedStart" not in found["_first"] and "listedStart" in found["_empty"]
    assert found["_second"]["semantic"]["status"] == "modeled"
print(f"PASS decoding restarts at trusted starts: {len(RESTART)} restarts, {len(KEPT)} explained crossings, empty, unwind-only, ELF and ARM64 starts")
