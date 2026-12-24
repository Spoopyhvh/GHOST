"""Compile inferred declarations and compare an inferred body with native C."""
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
        asm, obj = root / "test.s", root / "test.o"
        asm.write_text((".p2align 2\n" if arm else ".intel_syntax noprefix\n") + f"""
.globl _sparse, _gap, _idle, _vectors, _two, _checked
_checked:
 {"cbz x0, Lempty" if arm else "test rdi,rdi; jz Lempty"}
 {"ldr w8,[x0]" if arm else "mov ecx,[rdi]"}
 {"ldr w0,[x0,#4]" if arm else "mov eax,[rdi+4]"}
 ret
Lempty:
 {"mov x0,#0" if arm else "xor eax,eax"}
 ret
_two:
 {"ldr w8,[x0]" if arm else "mov eax,[rdi]"}
 {"ldr w9,[x0,#4]" if arm else "mov ecx,[rdi+4]"}
 {"ldr w8,[x1]" if arm else "mov eax,[rsi]"}
 {"ldr w9,[x1,#4]" if arm else "mov ecx,[rsi+4]"}
 {"add x0,x0,x1" if arm else "lea rax,[rdi+rsi]"}
 ret
_sparse:
 {"ldur x8,[x0,#1]" if arm else "mov rax,[rdi+1]"}
 {"ldrh w0,[x0,#16]" if arm else "movzx eax,word ptr [rdi+16]"}
 ret
_gap:
 {"add x0,x2,#1" if arm else "lea rax,[rdx+1]"}
 ret
_idle:
 ret
_vectors:
 {"ldp q0,q1,[x0]" if arm else "movups xmm0,[rdi]"}
 {"nop" if arm else "movups xmm1,[rdi+16]"}
 ret
""")
        def run(*args):
            subprocess.run(args, check=True)
        def report(*args):
            return json.loads(subprocess.check_output([CLI, obj, *args]))
        def inspect(name):
            address = next(f["address"] for f in report()["functions"] if f["name"].lstrip("_") == name)
            return report("--types", address)
        run("clang", "-arch", arch, "-c", asm, "-o", obj)
        assert inspect("gap")["bestEffort"]["typedReadable"]["status"] == "unavailable"
        checked = inspect("checked")["bestEffort"]["typedReadable"]
        # The arm64 result overwrites the input on one path. On x86 the
        # incoming pointer is distinct from the result on both paths.
        assert checked["localNames"] == ({} if arm else {"rdi": "inputRecordAddress"})
        two = inspect("two")["bestEffort"]["typedReadable"]
        assert len(two["declarations"]) == 2
        for name in ("inputRecord", "inputRecord_1"):
            assert "*" + name in two["prototype"]
            assert any(name + "->field_4" in line["text"] for line in two["lines"])
            assert any("(uintptr_t)" + name + ";" in line["text"] and line["confidence"] == "inferred"
                       for line in two["lines"])
        sparse = inspect("sparse")
        layout, = sparse["candidates"]
        assert layout["minimumBytes"] == 18
        signature = inspect("gap")["signature"]
        assert [p["argumentIndex"] for p in signature["parameters"]] == [2], signature
        assert signature["prototype"] is None and signature["blockers"]
        idle = inspect("idle")["signature"]
        assert not idle["parameters"] and idle["prototype"] is None
        vector, = inspect("vectors")["candidates"]
        assert "uint8_t field_0[16]" in vector["declaration"]

        src = root / "update.c"
        src.write_text("""
struct record { unsigned id; unsigned long count; unsigned short tag; };
unsigned long update(unsigned long input, struct record *p) {
    p->id = input;
    return p->count + p->tag;
}
""")
        run("clang", "-arch", arch, "-O2", "-c", src, "-o", obj)
        info = inspect("update")
        record, = info["candidates"]
        signature = info["signature"]
        value, ptr = signature["parameters"]
        assert value["type"] == "uint64_t" and ptr["type"] == record["type"] + " *"
        assert signature["returnRegister"] == ("x0" if arm else "rax")
        assert signature["confidence"] == "inferred" and signature["prototype"].endswith(";")
        assert not signature["blockers"] and len(signature["returnSites"]) == 1
        assert value["readAt"] and ptr["readAt"]
        code = ["#include <stdint.h>", "#include <stddef.h>"]
        # Separate translation units may both have a function at address zero.
        for layout in (sparse["candidates"][0], vector):
            test = root / "layout.c"
            test.write_text("\n".join(code + [layout["declaration"]] + [
                f'_Static_assert(offsetof({layout["type"]}, {f["name"]}) == {f["offset"]}, "offset");'
                for f in layout["fields"]]))
            run("clang", "-arch", arch, "-fsyntax-only", test)
        typed = info["bestEffort"]["typedReadable"]
        assert typed["prototype"] == signature["suggestedPrototype"]
        assert typed["declarations"] == [record["declaration"]]
        raw = info["bestEffort"]["readable"]
        assert typed["hidden"] == raw["hidden"] and typed["names"] == raw["names"]
        assert [l["from"] for l in typed["lines"]] == [l["from"] for l in raw["lines"]]
        body = [l["text"] for l in typed["lines"]]
        locals_ = typed["localNames"]
        assert locals_["x0" if arm else "rdi"] == "arg0Value"
        assert set(locals_.values()) >= {"inOutRecord_field_8", "inOutRecord_field_10"}
        assert any("return " in l and "inOutRecord_field_8" in l and "inOutRecord_field_10" in l for l in body)
        assert not two["localNames"].keys() & ({"x8", "x9"} if arm else {"rax", "rcx"})
        assert any("inOutRecord->field_0" in l for l in body)
        assert any(" = arg0;" in l for l in body)
        assert all("arg1->" not in l for l in body)
        typed_code = code + typed["declarations"] + [typed["prototype"][:-1] + " {",
                     "uint64_t frame[16], in_rsp=(uintptr_t)(frame+8), in_rbp=0;"] + body + ["}"]
        code += [record["declaration"], signature["prototype"][:-1] + " {",
                 "uint64_t frame[16], in_rsp=(uintptr_t)(frame+8), in_rbp=0;",
                 "uint64_t in_x0=arg0, in_rdi=arg0, in_x1=(uintptr_t)arg1, in_rsi=(uintptr_t)arg1;"]
        code += [l["text"] for l in info["bestEffort"]["lines"]]
        code.append("}")
        code.append("""
struct record { unsigned id; unsigned long count; unsigned short tag; };
extern unsigned long update(unsigned long, struct record *);
int main(void) {
    for (unsigned long i=0; i<1024; i++) {
        struct record a = {0, i*0x9e3779b97f4a7c15UL, (unsigned short)(i*311)};
        TYPE b = {.field_0=0, .field_8=a.count, .field_10=a.tag};
        if (update(i, &a) != NAME(i, &b)) return 1;
        if (a.id != b.field_0 || a.count != b.field_8 || a.tag != b.field_10) return 2;
    }
}
""".replace("TYPE", record["type"]).replace("NAME", signature["name"]))
        test, exe = root / "body.c", root / "body"
        test.write_text("\n".join(code))
        run("clang", "-arch", arch, "-O1", test, obj, "-o", exe)
        run(exe)
        test.write_text("\n".join(typed_code + [code[-1]]))
        run("clang", "-arch", arch, "-O1", test, obj, "-o", exe)
        run(exe)
        print(arch, "PASS signature gaps and 1024 native comparisons per positional and typed body")
