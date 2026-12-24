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

        # One scratch register holds two fields. A branch can either exit
        # before the second load or bring both definitions to one return.
        asm.write_text(""".globl _separate, _merged, _backedge
_backedge:
 ldr x10,[x0,#16]
 ldr x8,[x0]
Lagain:
 add x9,x8,#1
 ldr x8,[x0,#8]
 cbnz x8,Lagain
 mov x0,x9
 ret
_separate:
 ldr x8,[x0]
 cbz x8,Lzero
 ldr x8,[x0,#8]
 add x0,x8,#1
 ret
Lzero:
 mov x0,#0
 ret
_merged:
 ldr x8,[x0]
 cbz x8,Ljoin
 ldr x8,[x0,#8]
Ljoin:
 add x0,x8,#1
 ret
""" if arm else """.intel_syntax noprefix
.globl _separate, _merged, _backedge
_backedge:
 mov r10,[rdi+16]
 mov r8,[rdi]
Lagain:
 lea rax,[r8+1]
 mov r8,[rdi+8]
 test r8,r8
 jnz Lagain
 ret
_separate:
 mov r8,[rdi]
 test r8,r8
 jz Lzero
 mov r8,[rdi+8]
 lea rax,[r8+1]
 ret
Lzero:
 xor eax,eax
 ret
_merged:
 mov r8,[rdi]
 test r8,r8
 jz Ljoin
 mov r8,[rdi+8]
Ljoin:
 lea rax,[r8+1]
 ret
""")
        run("clang", "-arch", arch, "-c", asm, "-o", obj)
        split = inspect("separate")["bestEffort"]["typedReadable"]
        merged = inspect("merged")["bestEffort"]["typedReadable"]
        scratch = "x8" if arm else "r8"
        assert scratch not in merged["splitLocals"]
        backedge = inspect("backedge")["bestEffort"]["typedReadable"]
        assert scratch not in backedge["splitLocals"]
        assert any(scratch + " + 1" in l["text"] for l in backedge["lines"])
        a, b = split["splitLocals"][scratch]
        assert [a["name"], b["name"]] == ["inputRecord_field_0", "inputRecord_field_8"]
        for item in (a, b):
            for i in [item["definition"], *item["uses"]]:
                assert item["name"] in split["lines"][i]["text"]
                assert split["lines"][i]["confidence"] == "inferred"
        assert any("return inputRecord_field_8 + 1;" in l["text"] for l in split["lines"])
        check = root / "separate.c"
        record_type = split["declarations"][0].split("{")[0].strip()
        function = split["prototype"].split()[1].split("(")[0]
        check.write_text("\n".join([
            "#include <stdint.h>", *split["declarations"], split["prototype"][:-1] + " {",
            *(l["text"] for l in split["lines"]), "}",
            "extern uint64_t separate(void *);",
            "int main(void) {",
            "  for (uint64_t i=0; i<512; ++i) {",
            "    " + record_type + " fields = {.field_0=i%2, .field_8=i*0x9e3779b97f4a7c15ULL};",
            f"    if (separate(&fields) != {function}(&fields)) return 1;",
            "  }",
            "}",
        ]))
        run("clang", "-arch", arch, "-O1", check, obj, "-o", root / "separate")
        run(root / "separate")
        print(arch, "PASS 512 native split-local comparisons and ambiguous join")

        # A simple counted loop and a field preserved across a real call.
        lib = root / "names.dylib"
        asm.write_text(""".globl _loop,_caller,_other
_loop:
 ldr x8,[x0]
 ldr x9,[x0,#8]
 mov x10,#0
Ltop:
 add x9,x9,x10
 add x10,x10,#1
 cmp x10,x8
 b.lo Ltop
 mov x0,x9
 ret
_caller:
 stp x19,x30,[sp,#-16]!
 ldr x19,[x0]
 ldr x8,[x0,#8]
 bl _other
 add x0,x19,#1
 ldp x19,x30,[sp],#16
 ret
_other:
 ret
""" if arm else """.intel_syntax noprefix
.globl _loop,_caller,_other
_loop:
 mov r8,[rdi]
 mov r9,[rdi+8]
 xor r10d,r10d
Ltop:
 add r9,r10
 inc r10
 cmp r10,r8
 jb Ltop
 mov rax,r9
 ret
_caller:
 push rbx
 mov rbx,[rdi]
 mov r8,[rdi+8]
 call _other
 lea rax,[rbx+1]
 pop rbx
 ret
_other:
 ret
""")
        run("clang", "-arch", arch, "-dynamiclib", asm, "-o", lib)
        def named_body(name):
            catalog = json.loads(subprocess.check_output([CLI, lib]))
            addr = next(f["address"] for f in catalog["functions"] if f["name"].lstrip("_") == name)
            return json.loads(subprocess.check_output([CLI, lib, "--types", addr]))["bestEffort"]
        loop = named_body("loop")["typedReadable"]
        counter = "x10" if arm else "r10"
        assert loop["localNames"][counter] == "loopIndex"
        assert any("while (loopIndex < inputRecord_field_0)" in l["text"] for l in loop["lines"])
        assert ("x9" if arm else "r9") not in loop["localNames"]
        loop_test, loop_exe = root / "loop.c", root / "loop"
        record_type = loop["declarations"][0].split("{")[0].strip()
        function = loop["prototype"].split()[1].split("(")[0]
        loop_test.write_text("\n".join([
            "#include <stdint.h>", *loop["declarations"], loop["prototype"][:-1] + " {",
            *(line["text"] for line in loop["lines"]), "}",
            "extern uint64_t loop(void *);",
            "int main(void) {",
            "  for (uint64_t i=1; i<=256; ++i) {",
            "    " + record_type + " fields = {.field_0=i, .field_8=i*0x9e3779b97f4a7c15ULL};",
            f"    if (loop(&fields) != {function}(&fields)) return 1;",
            "  }",
            "}",
        ]))
        run("clang", "-arch", arch, "-O1", loop_test, asm, "-o", loop_exe)
        run(loop_exe)
        call = named_body("caller")
        preserved = "x19" if arm else "rbx"
        assert call["typedReadable"]["localNames"] == {preserved: "inputRecord_field_0"}
        assert any("return inputRecord_field_0 + 1;" in l["text"] for l in call["typedReadable"]["lines"])
        for old, new in zip(call["readable"]["lines"], call["typedReadable"]["lines"]):
            if old["confidence"] == "unverified":
                assert old == new
        variant = asm.read_text().replace("x10,#1", "x10,#2").replace("inc r10", "add r10,2")
        variant = variant.replace("ldr x19,[x0]", "mov x19,x0\n ldr x9,[x0]")
        variant = variant.replace("mov rbx,[rdi]", "mov rbx,rdi\n mov r10,[rdi]")
        asm.write_text(variant)
        run("clang", "-arch", arch, "-dynamiclib", asm, "-o", lib)
        assert counter not in named_body("loop")["typedReadable"]["localNames"]
        assert named_body("caller")["typedReadable"]["localNames"] == {preserved: "inputRecordAddressCopy"}

        print(arch, "PASS 256 native loop comparisons and call preservation checks")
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
