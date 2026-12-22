"""Type and name hints require positive evidence on both sides of a call."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

CLI = os.environ.get("GHOST_TEST_CLI", Path(__file__).resolve().parents[1] / "dist/GhostCLI")
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    for arch in ("arm64", "x86_64"):
        arm = arch == "arm64"
        jump = "b" if arm else "jmp"
        move = "mov x0,x1" if arm else "mov rdi,rsi"
        narrow = "mov w0,w1" if arm else "mov edi,esi"
        signed = "ldrsb x8,[x0]" if arm else "movsx rax,byte ptr [rdi]"
        unsigned = "ldrb w9,[x0]" if arm else "movzx ecx,byte ptr [rdi]"
        second = "ldrh w0,[x0,#4]" if arm else "movzx eax,word ptr [rdi+4]"
        asm, lib = root / "roles.s", root / "roles.dylib"
        asm.write_text((".p2align 2\n" if arm else ".intel_syntax noprefix\n") + f"""
.globl _read_record, _mixed, _wrapper, _truncated, _copy, _indirect, _recursive, _same, _call, _write_record
_read_record:
 {signed}
 {second}
 ret
_mixed:
 {signed}
 {unsigned}
 {second}
 ret
_wrapper:
 {move}
 {jump} _read_record
_truncated:
 {narrow}
 {jump} _read_record
_same:
 {"mov x1,x0" if arm else "mov rsi,rdi"}
 {jump} _memcpy
_write_record:
 {"str w1,[x0]" if arm else "mov [rdi],esi"}
 {"str w1,[x0,#4]" if arm else "mov [rdi+4],esi"}
 {"mov w0,w1" if arm else "mov eax,esi"}
 ret
_call:
 {"stp x29,x30,[sp,#-16]!" if arm else "push rbp"}
 {"bl" if arm else "call"} _write_record
 {"ldp x29,x30,[sp],#16" if arm else "pop rbp"}
 ret
_copy:
 {jump} _memcpy
_indirect:
 {"br x1" if arm else "jmp rsi"}
_recursive:
 {jump} _recursive
""")
        subprocess.run(["clang", "-arch", arch, "-dynamiclib", asm, "-o", lib], check=True)
        def report(*args):
            return json.loads(subprocess.check_output([CLI, lib, *args], timeout=15))
        addresses = {f["name"].lstrip("_"): f["address"] for f in report()["functions"]}
        def view(name):
            return report("--types", addresses[name])
        record, = view("read_record")["candidates"]
        assert [f["signedness"] for f in record["fields"]] == ["signed", "unsigned"]
        assert "    int8_t field_0;" in record["declaration"]
        mixed, = view("mixed")["candidates"]
        assert mixed["fields"][0]["signedness"] == "mixed"
        assert "uint8_t field_0;" in mixed["declaration"]
        hint, = view("wrapper")["parameterHints"]
        assert hint["argumentIndex"] == 1 and hint["type"] == record["type"] + " *", hint
        assert hint["suggestedName"] == "inputRecord"
        assert hint["sources"][0]["target"] == addresses["read_record"]
        assert hint["sources"][0]["parameterIndex"] == 0
        assert view("wrapper")["referencedDeclarations"] == [record["declaration"]]
        for name in ("truncated", "indirect", "recursive"):
            assert not view(name)["parameterHints"], name
        named = view("write_record")["signature"]
        assert "*outputRecord" in named["suggestedPrototype"] and "*arg0" in named["prototype"]
        direct, = view("call")["parameterHints"]
        assert direct["suggestedName"] == "outputRecord" and direct["argumentIndex"] == 0
        conflict = view("same")["parameterHints"][0]
        assert len(conflict["sources"]) == 2 and conflict["suggestedName"] is None
        assert conflict["type"] is None
        copy = view("copy")["parameterHints"]
        assert [h["suggestedName"] for h in copy] == ["destination", "source", "byteCount"], copy
        print(arch, "PASS signedness, forwarding, import roles and conservative fallbacks")
