"""Calls that never return, function starts after padding, and unwind conflicts."""
import json
import os
from pathlib import Path
import struct
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
ARCHES = ("arm64", "x86_64")


def run(*command):
    subprocess.run([str(c) for c in command], check=True, timeout=60)


def analyze(path):
    out = subprocess.run([CLI, path, "--best-effort"], check=True, capture_output=True, timeout=60).stdout
    report = json.loads(out)
    assert "error" not in report, report
    return {f["name"]: f for f in report["functions"]}


def best(function):
    assert function["semantic"]["status"] == "partial", function["name"]
    result = function["semantic"]["bestEffort"]
    assert result["status"] == "available", function["name"]
    return result


def call(function):
    rows = [l for l in best(function)["lines"] if "call" in l]
    assert len(rows) == 1, (function["name"], rows)
    return rows[0]


def check(function, ends, name):
    """The call ends the path exactly when the import is known not to return."""
    row, result = call(function), best(function)
    details, texts = row["call"], [l["text"] for l in result["lines"]]
    after = [l for l in result["lines"] if int(l["address"], 16) > int(row["address"], 16)]
    assert details["returns"] == ("never, inferred" if ends else "not known"), (function["name"], details)
    assert details["import"] == name, (function["name"], details)
    assert ("does not return, inferred from the import name" in row["text"]) == ends, row
    assert row["confidence"] != "modeled", row
    unreached = {o["address"] for o in result["omitted"] if o["kind"] == "unreached"}
    if ends:
        assert after and unreached and all(l["ir"] == "unreached" for l in after), (function["name"], after)
        following = min((l["address"] for l in after), key=lambda a: int(a, 16))
        assert following in unreached and unreached <= {l["address"] for l in after}, (following, unreached)
        assert not any("return " in l["text"] and l["ir"].startswith("return") for l in result["lines"]), texts
        assert not any("continues past" in t for t in texts), texts
    else:
        assert not unreached and any(l["ir"].startswith("return") for l in after), (function["name"], texts)


def source(arch, functions, prefix="_"):
    align = ".p2align 2\n" if arch == "arm64" else ""
    return ".text\n" + align + "".join(f".globl {prefix}{n}\n{prefix}{n}:\n{body}\n" for n, body in functions.items())


# A call to an import, then code that would run if the call returned.
def caller(arch, target):
    if arch == "arm64":
        return f" stp x29,x30,[sp,#-16]!\n bl {target}\n mov w0,#5\n ldp x29,x30,[sp],#16\n ret"
    return f" pushq %rax\n callq {target}\n movl $5,%eax\n popq %rcx\n retq"


# name in the C library: whether a call to it ends the path
NAMES = {"exit": True, "_exit": True, "abort": True, "__stack_chk_fail": True, "__assert_rtn": True,
         "longjmp": True, "__cxa_throw": True, "errx": True,
         "puts": False, "warnx": False, "atexit": False, "setjmp": False, "exit2": False,
         "my_abort": False, "exit$x": False}

with tempfile.TemporaryDirectory(prefix="ghost-noreturn-") as folder:
    tmp = Path(folder)
    checked = 0

    # Object files: the relocation names the import.
    for arch in ARCHES:
        for system, prefix in (("macos14", "_"), ("linux-gnu", "")):
            asm, obj = tmp / f"o-{arch}-{system}.s", tmp / f"o-{arch}-{system}.o"
            names = {f"f{n}": key for n, key in enumerate(NAMES)}
            asm.write_text(source(arch, {n: caller(arch, prefix + key) for n, key in names.items()}, prefix))
            vendor = "apple" if system == "macos14" else "unknown"
            run("clang", "-target", f"{arch}-{vendor}-{system}", "-c", asm, "-o", obj)
            functions = analyze(obj)
            for n, key in names.items():
                check(functions[prefix + n], NAMES[key], prefix + key)
                checked += 1

    # Linked images: the call goes through a stub, or through the pointer slot.
    # A function defined here is never judged by its name.
    for arch in ARCHES:
        local = " mov w0,#1\n ret" if arch == "arm64" else " movl $1,%eax\n retq"
        functions = {n: caller(arch, "_" + n[2:]) for n in ("f_exit", "f__exit", "f_abort", "f_puts", "f_longjmp")}
        functions |= {"f_local": caller(arch, "_errx"), "errx": local, "f_wrapper": caller(arch, "_quits"),
                      "quits": caller(arch, "_exit")}
        if arch == "x86_64":
            functions["f_slot"] = caller(arch, "*_exit@GOTPCREL(%rip)")
        asm, lib = tmp / f"l-{arch}.s", tmp / f"l-{arch}.dylib"
        asm.write_text(source(arch, functions))
        run("clang", "-arch", arch, "-dynamiclib", asm, "-o", lib)
        found = analyze(lib)
        for n, ends in (("f_exit", True), ("f__exit", True), ("f_abort", True), ("f_longjmp", True),
                        ("f_puts", False), ("quits", True)):
            check(found["_" + n], ends, "_exit" if n == "quits" else "_" + n[2:])
            checked += 1
        # No proof about these two, so the path goes on after the call.
        check(found["_f_local"], False, None)
        check(found["_f_wrapper"], False, None)
        if arch == "x86_64":
            check(found["_f_slot"], True, "_exit")

    # PE: the import table names the slot.
    def pe(symbol, provider="KERNEL32.dll"):
        image = bytearray(0x600)
        image[:2] = b"MZ"
        struct.pack_into("<I", image, 60, 128)
        image[128:132] = b"PE\0\0"
        struct.pack_into("<HH", image, 132, 0x8664, 1)
        struct.pack_into("<H", image, 148, 240)
        struct.pack_into("<HB", image, 152, 0x20b, 0)
        struct.pack_into("<I", image, 152 + 16, 0x1000)
        struct.pack_into("<QII", image, 152 + 24, 0x140000000, 0x1000, 0x200)
        struct.pack_into("<II", image, 152 + 56, 0x2000, 0x200)
        struct.pack_into("<I", image, 152 + 108, 16)
        struct.pack_into("<II", image, 152 + 112 + 8, 0x1100, 40)
        image[392:397] = b".text"
        struct.pack_into("<IIII", image, 400, 0x400, 0x1000, 0x400, 0x200)
        struct.pack_into("<I", image, 428, 0x60000020)
        # sub rsp,40; call [rip+slot]; mov eax,5; add rsp,40; ret
        code = bytes.fromhex("4883ec28 ff15") + struct.pack("<i", 0x1180 - 0x100a) + bytes.fromhex("b805000000 4883c428 c3")
        image[0x200:0x200 + len(code)] = code
        struct.pack_into("<IIIII", image, 0x300, 0x1160, 0, 0, 0x11a0, 0x1180)
        struct.pack_into("<Q", image, 0x360, 0x11c0)
        struct.pack_into("<Q", image, 0x380, 0x11c0)
        dll = provider.encode() + b"\0"
        assert len(dll) <= 32
        image[0x3a0:0x3a0 + len(dll)] = dll
        text = b"\0\0" + symbol.encode() + b"\0"
        image[0x3c0:0x3c0 + len(text)] = text
        return bytes(image)

    for symbol, ends in (("ExitProcess", True), ("ExitProcessX", False), ("GetLastError", False)):
        path = tmp / f"{symbol}.exe"
        path.write_bytes(pe(symbol))
        entry = next(f for f in analyze(path).values() if f["address"] == "0x140001000")
        check(entry, ends, "KERNEL32.dll!" + symbol)
        checked += 1

    # DLL matching ignores ASCII case. Entry names and the complete provider
    # must both match, including when the symbol itself contains a bang.
    for provider, symbol, ends in (
        ("probe.dll", "ExitThread", False),
        ("KeRnEl32.DLL", "ExitThread", True),
        ("KERNELBASE.DLL", "ExitThread", True),
        ("kernel32.dll", "exitthread", False),
        ("kernel32.dll.bak", "ExitThread", False),
        ("kernel32.dll", "Other!ExitThread", False),
        ("kernel32.dll", "FreeLibraryAndExitThread", True),
        ("ntdll.dll", "RtlExitUserProcess", True),
        ("probe.dll", "RtlExitUserProcess", False),
        ("kernel32.dll", "abort", False),
        ("msvcrt.dll", "abort", True),
        ("ucrtbase.dll", "quick_exit", True),
        ("ucrtbase.dll", "ExitThread", False),
        ("vcruntime140.dll", "_CxxThrowException", True),
        ("probe.dll", "_CxxThrowException", False),
    ):
        path = tmp / "provider.exe"
        path.write_bytes(pe(symbol, provider))
        entry = next(f for f in analyze(path).values() if f["address"] == "0x140001000")
        check(entry, ends, provider + "!" + symbol)
        checked += 1

    # A block that only the return of such a call would reach is accounted for.
    for arch in ARCHES:
        body = (" stp x29,x30,[sp,#-16]!\n bl _exit\n cbz w0,1f\n mov w0,#5\n1: ldp x29,x30,[sp],#16\n ret" if arch == "arm64"
                else " pushq %rax\n callq _exit\n testl %eax,%eax\n je 1f\n movl $5,%eax\n1: popq %rcx\n retq")
        asm, lib = tmp / f"b-{arch}.s", tmp / f"b-{arch}.dylib"
        asm.write_text(source(arch, {"after": body}))
        run("clang", "-arch", arch, "-dynamiclib", asm, "-o", lib)
        function = analyze(lib)["_after"]
        check(function, True, "_exit")
        result = best(function)
        stated = {o["address"] for o in result["omitted"]} | {l["address"] for l in result["lines"] if l["ir"] != "unreached"}
        assert {r["address"] for r in function["semantic"]["ir"] if r["reachable"]} <= stated, (arch, result["omitted"])
        assert sum("reached only through a call" in l["text"] for l in result["lines"]) == 2, arch

    # Seven zero bytes after a call that never returns. The last one and the
    # first bytes of the next function form a valid instruction.
    asm, lib = tmp / "pad.s", tmp / "pad.dylib"
    asm.write_text(".text\n.globl _first\n_first:\n pushq %rbp\n movq %rsp,%rbp\n callq _exit\n"
                   " .byte 0,0,0,0,0,0,0\n_second:\n pushq %rbp\n movq %rsp,%rbp\n callq _puts\n popq %rbp\n retq\n")
    run("clang", "-arch", "x86_64", "-dynamiclib", asm, "-o", lib)
    run("strip", "-x", lib)
    found = sorted(analyze(lib).values(), key=lambda f: int(f["address"], 16))
    base = int(found[0]["address"], 16)
    assert [int(f["address"], 16) - base for f in found[:2]] == [0, 16], [(f["address"], f["end"]) for f in found]
    assert int(found[0]["end"], 16) == base + 16
    assert all(int(l["address"], 16) < base + 16 for l in best(found[0])["lines"])
    lines = [l for l in best(found[1])["lines"] if l["ir"] != "variable"]
    assert lines[0]["address"] == found[1]["address"], lines[0]
    check(found[0], True, "_exit")
    check(found[1], False, "_puts")

    # Without proof that the callee stops, the call may return into the
    # padding. That byte is unknown and the next function decodes on its own.
    asm.write_text(".text\n.globl _first\n_first:\n pushq %rbp\n movq %rsp,%rbp\n callq _quits\n .byte 0\n"
                   ".globl _second\n_second:\n pushq %rbp\n movq %rsp,%rbp\n popq %rbp\n retq\n"
                   ".globl _quits\n_quits:\n pushq %rax\n callq _exit\n")
    run("clang", "-arch", "x86_64", "-dynamiclib", asm, "-o", lib)
    found = analyze(lib)
    first = found["_first"]
    assert int(first["end"], 16) == int(first["address"], 16) + 10, first["end"]
    assert any("__undecoded" in l["text"] and l["confidence"] == "unverified" for l in best(first)["lines"])
    assert found["_second"]["address"] == first["end"] and found["_second"]["semantic"]["status"] == "modeled"
    assert call(first)["call"]["returns"] == "not known"

    # Unwind information that contradicts the code makes the offset unknown.
    conflicts = 0
    for arch in ARCHES:
        if arch == "arm64":
            def frame(cfi):
                return (" .cfi_startproc\n sub sp,sp,#32\n stp x29,x30,[sp,#16]\n" + cfi +
                        " bl _puts\n ldp x29,x30,[sp,#16]\n add sp,sp,#32\n ret\n .cfi_endproc")
            right = " .cfi_def_cfa_offset 32\n .cfi_offset w30,-8\n .cfi_offset w29,-16\n"
            wrong = right.replace("offset 32", "offset 48")
            register, tracked, expected = "sp", -32, -48
        else:
            def frame(cfi):
                return (" .cfi_startproc\n subq $24,%rsp\n" + cfi + " callq _puts\n addq $24,%rsp\n retq\n .cfi_endproc")
            right, wrong = " .cfi_def_cfa_offset 32\n", " .cfi_def_cfa_offset 48\n"
            register, tracked, expected = "rsp", -24, -40
        asm, lib = tmp / f"u-{arch}.s", tmp / f"u-{arch}.dylib"
        asm.write_text(source(arch, {"right": frame(right), "wrong": frame(wrong)}))
        run("clang", "-arch", arch, "-dynamiclib", asm, "-o", lib)
        found = analyze(lib)
        good, bad = best(found["_right"]), best(found["_wrong"])
        assert good["stackConflicts"] == [] and good["stackChecks"] == {
            "agreed": 2, "noUnwindInformation": 0, "offsetUnknown": 0}, (arch, good["stackChecks"], good["stackConflicts"])
        assert all(l["stackOffset"] is not None for l in good["lines"] if "stackOffset" in l)
        row, = bad["stackConflicts"]
        assert (row["register"], row["tracked"], row["expected"]) == (register, tracked, expected), (arch, row)
        assert row["address"] == call(found["_wrong"])["address"]
        moves = [l for l in bad["lines"] if "stackOffset" in l]
        assert len(moves) == 2 and all(l["stackOffset"] is None and l["confidence"] == "unverified" and
                                       "conflicts with" in l["stackOffsetReason"] for l in moves), (arch, moves)
        conflicts += 1

print(f"never-return calls and unwind conflicts verified: {checked} imports, {conflicts} conflicts")
