"""Guarded x86-64 dispatch, with and without a spill of the original index."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

CLI = os.environ.get("GHOST_TEST_CLI", "dist/GhostCLI")
direct = """dec edi
 cmp edi,2
 ja Ldefault
 xor eax,eax"""
spill = """mov ecx,edi
 mov qword ptr [rbp-16],rcx
 sub edi,2
 ja Ldefault
 mov rdi,qword ptr [rbp-16]"""
wide = """mov qword ptr [rbp-16],rdi
 sub rdi,2
 ja Ldefault
 mov rdi,qword ptr [rbp-16]"""


def check(folder, guard, expected, reverse=False, incomplete=False):
    source, path = folder / "table.s", folder / "table.dylib"
    add = "add rax,rcx\n jmp rax" if reverse else "add rcx,rax\n jmp rcx"
    prelude = "mov rdi,rbx\n call _helper\n mov edi,ebx" if incomplete else ""
    second = "0x7fffffff" if incomplete else "Lsecond-Ltable"
    source.write_text(f""".intel_syntax noprefix
.text
.globl _choose
_choose:
 push rbp
 mov rbp,rsp
 {prelude}
 {guard}
Lbase:
 lea rax,[rip+Ltable]
 movsxd rcx,dword ptr [rax+rdi*4]
 {add}
Lfirst:
 mov eax,21
 pop rbp
 ret
Lsecond:
 mov eax,42
 pop rbp
 ret
Ldefault:
 mov eax,99
 pop rbp
 ret
.p2align 2
Ltable:
 .long Lfirst-Ltable, {second}, Lfirst-Ltable
.globl _helper
_helper:
 ret
""")
    subprocess.run(["clang", "-arch", "x86_64", "-dynamiclib", source, "-o", path], check=True)
    report = json.loads(subprocess.check_output([CLI, path, "--best-effort"]))
    f = next(f for f in report["functions"] if f["name"] == "_choose")
    if not expected:
        assert not f.get("switches"), guard
        return
    switch, = f["switches"]
    ops = {i["address"]: i["operands"] for i in report["instructions"]}
    assert switch["selector"] == expected
    if incomplete:
        assert switch["cases"][1]["target"] is None
        # A missing destination can re-enter the prologue after a call.
        # Candidate edges must not turn a preserved register into a proof.
        move, = [l for l in f["semantic"]["bestEffort"]["lines"] if l["text"] == "rdi = rbx;"]
        assert move["confidence"] != "modeled", move
        return
    assert [ops[c["target"]] for c in switch["cases"]] == ["eax, 0x15", "eax, 0x2a", "eax, 0x15"]
    line, = [l for l in f["semantic"]["bestEffort"]["lines"] if l["address"] == switch["dispatch"]]
    assert line["ir"] == "leave.jump" and line["confidence"] == "unverified"
    assert line["switch"] == switch and "__jump();" in line["text"]


with tempfile.TemporaryDirectory() as tmp:
    folder = Path(tmp)
    check(folder, direct, "edi")
    check(folder, direct, "edi", incomplete=True)
    check(folder, spill, "edi", True)
    check(folder, wide, "rdi", True)
    check(folder, direct.replace("dec edi", "dec rdi"), None)
    check(folder, direct.replace("xor eax,eax", "xor edi,edi"), None)
    check(folder, spill.replace("mov ecx,edi", "mov ecx,esi"), None)
    check(folder, spill.replace("16", "8", 1), None)
    check(folder, spill.replace("ja ", "jl "), None)
    check(folder, "je Lbase\n " + spill, None)
    check(folder, wide.replace("sub rdi", "sub edi"), None)
print("PASS x86-64 switch evidence for normalized and spilled indices")
