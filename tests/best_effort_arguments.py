"""Arguments of best-effort calls: on the stack, and left in place from the entry.

Both were wrong results in the comparison with Ghidra. The compiler's own
output is checked against the source, then cases that must not be listed.
"""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).parent))
from pe_fixture import synthetic_pe

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
SOURCE = """
typedef unsigned long u;
extern long eight(u, u, u, u, u, u, u, u, u, u, int, char);
extern int print(char *, const char *, ...);
extern void look(long *);
extern void use(void *, u);
long many(u a, u b) { return eight(1, 2, 3, 4, 5, 6, 7, 8, a, b, 11, 12) + 1; }
long twice(u a) { long r = eight(1, 2, 3, 4, 5, 6, 7, 8, a, 10, 11, 12); return r + eight(8, 7, 6, 5, 4, 3, 2, 1, 0, r, a, 9); }
int variable(char *p, long n) { return print(p, "%d %ld %s %d %d %d %d", 3, n, p, 4, 5, 6, 7) + 1; }
long kept(long *state) { if (state[1] == 7) look(state); return state[2]; }
long locals(u n) { volatile long a[4]; a[0] = n; a[1] = 2; use(0, n); return a[0] + a[1]; }
long object(u n) { long a[4] = {n, 2, 3, 4}; use(a, n); return n; }
"""
# Bytes of each argument on the stack: Apple packs, others use eight.
MANY = {"arm64-apple-macos14": 4, "aarch64-linux-gnu": 4, "x86_64-apple-macos14": 6, "x86_64-linux-gnu": 6}
VARIABLE = {"arm64-apple-macos14": 7, "aarch64-linux-gnu": 1, "x86_64-apple-macos14": 3, "x86_64-linux-gnu": 3}


def run(*args):
    return subprocess.run([str(a) for a in args], check=True, capture_output=True, timeout=60).stdout


def calls(path, *more):
    out = {}
    for f in json.loads(run(CLI, path, *more, "--best-effort"))["functions"]:
        lines = f["semantic"].get("bestEffort", {}).get("lines", [])
        out[f["name"].lstrip("_")] = [l for l in lines if "call" in l]
        for l in out[f["name"].lstrip("_")]:
            call = l["call"]
            assert l["confidence"] == "unverified"
            assert call["stackArgumentsMayBeMissing"] == ("stack arguments may be missing" in l["text"]), l
            assert len(call["stackArguments"]) == l["text"].count("on the stack */"), l
            for a in call["stackArguments"]:
                pointer = "sp" if "sp)" in l["text"] and "rsp" not in l["text"] else "rsp"
                place = pointer + (f" + {a['offset']}" if a["offset"] else "")
                assert f"*(uint{8 * a['bytes']}_t *)({place}) /* {a['evidence']}, on the stack */" in l["text"], l
                assert a["confidence"] == "inferred" and a["reason"] and a["storedAt"], l
    return out


def compiled(job):
    tmp, target, level = job
    obj = tmp / f"{target}{level}.o"
    run("clang", "-target", target, level, "-fno-stack-protector", "-ffreestanding", "-c", tmp / "in.c", "-o", obj)
    fn, case = calls(obj), (target, level)
    stack = lambda l: [(a["offset"], a["bytes"], a["evidence"]) for a in l["call"]["stackArguments"]]
    for line in fn["many"] + fn["twice"]:
        found = stack(line)
        assert len(found) == MANY[target], (case, line)
        # On x86-64 an alignment slot above the arguments can be unknown.
        assert target.startswith("x86") or not line["call"]["stackArgumentsMayBeMissing"], (case, line)
        offsets = [o for o, _, _ in found]
        assert offsets == ([0, 8, 16, 20] if target.startswith("arm64-apple") else [8 * k for k in range(len(found))]), (case, found)
    assert any(e == "likely" for l in fn["many"] + fn["twice"] for _, _, e in stack(l)), case
    [line] = fn["variable"]
    assert len(stack(line)) == VARIABLE[target], (case, line)
    # The register is only compared and read before the call, never set for it.
    first = "x0" if target.startswith(("arm64", "aarch64")) else "rdi"
    [line] = fn["kept"]
    assert first in {a["register"]: a["evidence"] for a in line["call"]["arguments"]}, (case, line)
    # A slot that is loaded again is a local variable.
    [line] = fn["locals"]
    assert not stack(line) and not line["call"]["stackArgumentsMayBeMissing"], (case, line)
    # The object's address is passed. It could be a structure passed by value.
    for line in fn["object"]:
        assert not stack(line), (case, line)
    return len(fn)


HAND = {
    "arm64": (".p2align 2\n", {
        # The slot's address is in another register.
        "copied": (" sub sp,sp,#32\n stp x29,x30,[sp,#16]\n mov x9,sp\n mov x8,#5\n str x8,[x9]\n mov x0,#1\n bl _ext\n ldp x29,x30,[sp,#16]\n add sp,sp,#32\n ret", 1, False),
        # Written on one path only.
        "maybe": (" sub sp,sp,#32\n stp x29,x30,[sp,#16]\n cbz x0,1f\n mov x8,#5\n str x8,[sp]\n1: mov x0,#1\n bl _ext\n ldp x29,x30,[sp,#16]\n add sp,sp,#32\n ret", 0, True),
        # The first call may change its arguments, so the second has none.
        "again": (" sub sp,sp,#32\n stp x29,x30,[sp,#16]\n mov x8,#5\n str x8,[sp]\n bl _ext\n bl _ext\n ldp x29,x30,[sp,#16]\n add sp,sp,#32\n ret", (1, 0), (False, True)),
        # The pointer is unknown.
        "lost": (" mov x9,sp\n and x9,x9,x1\n mov sp,x9\n mov x0,#1\n bl _ext\n ret", 0, True),
        "vector": (" sub sp,sp,#32\n stp x29,x30,[sp,#16]\n str d0,[sp]\n mov x0,#1\n bl _ext\n ldp x29,x30,[sp,#16]\n add sp,sp,#32\n ret", 0, True)}),
    "x86_64": (".intel_syntax noprefix\n", {
        "pushed": (" sub rsp,8\n mov edi,1\n mov esi,2\n mov edx,3\n mov ecx,4\n mov r8d,5\n mov r9d,6\n push 8\n push 7\n call _ext\n add rsp,24\n ret", 2, False),
        # Alignment: RAX carries no argument at entry.
        "aligned": (" push rax\n mov edi,1\n call _ext\n pop rcx\n ret", 0, False),
        # Pushed with free argument registers: a structure or alignment.
        "free": (" mov eax,7\n push rax\n mov edi,1\n call _ext\n add rsp,8\n ret", 0, True),
        "saved": (" push rbx\n mov rbx,rdi\n mov edi,1\n mov esi,2\n mov edx,3\n mov ecx,4\n mov r8d,5\n mov r9d,6\n call _ext\n mov rax,rbx\n pop rbx\n ret", 0, False)}),
}


def assembled(job):
    tmp, arch = job
    head, cases = HAND[arch]
    asm, obj = tmp / f"{arch}.s", tmp / f"{arch}.o"
    asm.write_text(head + "".join(f".globl _{n}\n_{n}:\n{body}\n" for n, (body, _, _) in cases.items()))
    run("clang", "-arch", arch, "-c", asm, "-o", obj)
    fn = calls(obj)
    for name, (_, count, more) in cases.items():
        for k, line in enumerate(fn[name]):
            want = count[k] if isinstance(count, tuple) else count, more[k] if isinstance(more, tuple) else more
            assert (len(line["call"]["stackArguments"]), line["call"]["stackArgumentsMayBeMissing"]) == want, (arch, name, line)
    return len(cases)


def microsoft(tmp):
    """Stack arguments begin above the 32 bytes that belong to the callee."""
    asm, obj = tmp / "pe.s", tmp / "pe.o"
    asm.write_text(".intel_syntax noprefix\n_start: sub rsp,56\n mov ecx,1\n mov edx,2\n mov r8d,3\n mov r9d,4\n"
                   " mov qword ptr [rsp+32],5\n mov qword ptr [rsp+40],6\n call Lhelper\n add rsp,56\n ret\nLhelper: ret\n")
    run("clang", "-arch", "x86_64", "-c", asm, "-o", obj)
    code = bytes.fromhex("".join(i["bytes"] for i in json.loads(run(CLI, obj))["instructions"]))
    image, section = bytearray(synthetic_pe(True)), 152 + 240
    image[512:512 + len(code)] = code
    struct.pack_into("<IIII", image, section + 8, len(code), 0x1000, 512, 512)
    (tmp / "in.exe").write_bytes(image)
    [line] = [l for lines in calls(tmp / "in.exe").values() for l in lines]
    assert [a["offset"] for a in line["call"]["stackArguments"]] == [32, 40], line


with tempfile.TemporaryDirectory(prefix="ghost-arguments-") as folder, ThreadPoolExecutor(4) as pool:
    tmp = Path(folder)
    (tmp / "in.c").write_text(SOURCE)
    count = sum(pool.map(compiled, [(tmp, t, l) for t in MANY for l in ("-O0", "-O2")]))
    count += sum(pool.map(assembled, [(tmp, a) for a in HAND]))
    microsoft(tmp)
print(f"PASS call arguments on the stack and from the entry in {count + 1} functions")
