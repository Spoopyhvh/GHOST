"""Field candidates must follow entry values, not register spellings."""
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
        arg = "x0" if arm else "rdi"
        cases = {
            "signed": ("ldrsb x8,[x0]\n strb w1,[x0,#4]",
                       "movsx rax,byte ptr [rdi]\n mov [rdi+4],sil"),
            "pair": ("ldp x8,x9,[x0]", "mov rax,[rdi]\n mov rcx,[rdi+8]"),
            "fields": ("ldr w8,[x0,#4]\n str x1,[x0,#16]\n ldr w9,[x0,#4]",
                       "mov eax,[rdi+4]\n mov [rdi+16],rsi\n mov ecx,[rdi+4]"),
            "alias": ("mov x8,x0\n ldr w9,[x8]\n str w1,[x0,#8]",
                      "mov rax,rdi\n mov ecx,[rax]\n mov [rdi+8],esi"),
            "overlap": ("ldr x8,[x0]\n str w1,[x0,#4]", "mov rax,[rdi]\n mov [rdi+4],esi"),
            "replace": ("ldr x0,[x0]\n ldr x8,[x0,#8]", "mov rdi,[rdi]\n mov rax,[rdi+8]"),
            "index": ("ldr x8,[x0]\n ldr x9,[x0,x1]", "mov rax,[rdi]\n mov rdx,[rdi+rsi]"),
            "narrow": ("mov w8,w0\n ldr w9,[x8]\n str w1,[x0,#8]",
                       "mov eax,edi\n mov ecx,[rax]\n mov [rdi+8],esi"),
            "spill": ("str x0,[sp,#-16]\n ldr x8,[sp,#-16]\n ldr w9,[x8]\n ldr w10,[x8,#4]",
                      "mov [rsp-16],rdi\n mov rax,[rsp-16]\n mov ecx,[rax]\n mov edx,[rax+4]"),
            "clobber": ("str x0,[sp,#-16]\n str w1,[sp,#-12]\n ldr x8,[sp,#-16]\n ldr w9,[x8]\n ldr w10,[x8,#4]",
                        "mov [rsp-16],rdi\n mov [rsp-12],esi\n mov rax,[rsp-16]\n mov ecx,[rax]\n mov edx,[rax+4]"),
            "mixed": ("ldr w8,[x0]\n ldr x9,[x0]\n str w1,[x0,#16]",
                      "mov eax,[rdi]\n mov rcx,[rdi]\n mov [rdi+16],esi"),
            "negative": ("ldur w8,[x0,#-4]\n str w1,[x0]\n str w1,[x0,#4]",
                         "mov eax,[rdi-4]\n mov [rdi],esi\n mov [rdi+4],esi"),
            "stack": ("ldr x8,[sp]\n ldr x9,[sp,#8]", "mov rax,[rsp]\n mov rdx,[rsp+8]"),
        }
        asm, obj = root / "fields.s", root / "fields.o"
        asm.write_text((".p2align 2\n" if arm else ".intel_syntax noprefix\n") +
                       "".join(f".globl _{n}\n_{n}:\n {b[0 if arm else 1]}\n ret\n" for n,b in cases.items()))
        subprocess.run(["clang", "-arch", arch, "-c", asm, "-o", obj], check=True)
        def report(*args):
            return json.loads(subprocess.check_output([CLI, obj, *args]))
        funcs = {f["name"].lstrip("_"): f for f in report()["functions"]}
        def types(name):
            return report("--types", funcs[name]["address"])["candidates"]
        def fields(name):
            body = report("--types", funcs[name]["address"])["bestEffort"]
            assert body["status"] == "available"
            readable = body["readable"]
            assert readable["status"] == "available"
            for i, src in enumerate(body["lines"]):
                if "field" not in src:
                    continue
                shown, = [l for l in readable["lines"] if i in l["from"]]
                assert src["field"]["expression"] in shown["text"]
                assert shown["confidence"] == src["confidence"]
            changed = [l for l in body["lines"] if "original" in l]
            for line in changed:
                assert line["confidence"] in ("inferred", "unverified")
                assert line["address"] == line["original"]["address"]
                assert line["field"]["expression"] in line["text"]
                assert "->" not in line["original"]["text"]
            return changed
        rows = fields("fields")
        assert len(rows) == 3 and rows[1]["text"].startswith("arg0->field_10 = ")
        assert "(int8_t)" in fields("signed")[0]["text"]
        pair = fields("pair")
        assert [l["field"]["offset"] for l in pair] == [0, 8]
        if arm:
            assert pair[0]["address"] == pair[1]["address"]
        assert not fields("overlap")
        layout, = types("fields")
        assert layout["register"] == arg and layout["confidence"] == "inferred"
        a, b = layout["fields"]
        assert (a["offset"], a["bytes"], b["offset"], b["bytes"]) == (4,4,16,8)
        assert len(a["evidence"]) == 2 and b["evidence"][0]["access"] == "write"
        assert b["expression"] == "arg0->field_10"
        assert a["evidence"][0]["address"] == funcs["fields"]["address"]
        assert len(types("alias")) == 1
        assert len(types("spill")) == 1
        for n in ("overlap", "replace", "index", "narrow", "stack", "clobber", "mixed", "negative"):
            assert not types(n), (n,types(n))
        for invalid in ("0xz", "0x1"):
            bad = subprocess.run([CLI, obj, "--types", invalid], capture_output=True)
            assert bad.returncode != 0
        print(arch, "PASS", len(cases), "field layout checks")

        # A compiled C layout provides independent offsets and widths.
        source = root / "example.c"
        source.write_text("""
struct record { unsigned id; unsigned long count; unsigned short tag; };
_Static_assert(__builtin_offsetof(struct record, count) == 8, "count");
_Static_assert(__builtin_offsetof(struct record, tag) == 16, "tag");
unsigned long update(unsigned value, struct record *p) {
    p->id = value;
    return p->count + p->tag;
}
""")
        subprocess.run(["clang", "-arch", arch, "-O2", "-c", source, "-o", obj], check=True)
        funcs = {f["name"].lstrip("_"): f for f in report()["functions"]}
        record, = types("update")
        assert record["argumentIndex"] == 1
        assert [(f["offset"], f["bytes"]) for f in record["fields"]] == [(0, 4), (8, 8), (16, 2)]
        print(arch, "PASS compiled C record")

        # Compile the displayed scalar operations against the independently
        # declared layout. Check both the return and every member after a store.
        view = report("--types", funcs["update"]["address"])["bestEffort"]
        assert len([l for l in view["lines"] if "field" in l]) == 3
        body = "\n".join(l["text"] for l in view["readable"]["lines"])
        check = root / "check.c"
        check.write_text(source.read_text().split("unsigned long update")[0] + """
#include <stdint.h>
extern unsigned long update(unsigned, struct record *);
#define field_0 id
#define field_8 count
#define field_10 tag
static uint64_t recovered(unsigned input, struct record *arg1) {
    uint64_t frame[16], in_rsp = (uintptr_t)(frame + 8), in_rbp = 0;
    uint64_t in_x0 = input, in_rdi = input;
""" + body + """
}
int main(void) {
    for (uint64_t i = 0; i < 1024; i++) {
        struct record a = {1, i * 0x9e3779b97f4a7c15ULL, (unsigned short)(i * 173)};
        struct record b = a;
        unsigned value = (unsigned)(i * 0x80000001u);
        if (update(value, &a) != recovered(value, &b)) return 1;
        if (a.id != b.id || a.count != b.count || a.tag != b.tag) return 2;
    }
}
""")
        exe = root / "check"
        subprocess.run(["clang", "-arch", arch, "-O1", check, obj, "-o", exe], check=True)
        subprocess.run([exe], check=True)
        print(arch, "PASS 1024 field access comparisons")
