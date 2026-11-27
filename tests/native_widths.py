"""Compare independently compiled source, emitted C and trusted assembly."""
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

root = Path(__file__).resolve().parents[1]
cli = os.environ.get("GHOST_TEST_CLI", str(root / "dist/GhostCLI"))
calls = {
    "wrap": ("x,y", "x*y+1"),
    "mixed": ("x,y", "(x<<32)+y"),
    "signed": ("x,y", "x+(((x^sign)<(y^sign))?7:9)"),
    "unsigned": ("x,y", "x>y?7:9"),
    "shift": ("x", "(x&sign)?UINT64_MAX:0"),
    "constant": ("", "UINT64_C(0xfedc89ab00000def)"),
    "address": ("x,y", "x+8*y-5"),
    "narrowflags": ("x,y", "(x<<32)+((((uint32_t)x^sign32)<((uint32_t)y^sign32))?7:9)"),
}


def execute(*args):
    return subprocess.run(args, check=True, timeout=30, capture_output=True).stdout


with TemporaryDirectory() as temporary:
    folder = Path(temporary)
    for architecture in ("arm64", "x86_64"):
        fixture = folder / "fixture.o"
        execute("clang", "-arch", architecture, "-c",
                root / "fixtures/native_widths.S", "-o", fixture)
        report = json.loads(execute(cli, fixture))
        modeled = {f["name"]: f["semantic"] for f in report["functions"]}
        ins = {i["address"] for i in report["instructions"]}
        code = ["#include <stdint.h>"]
        for name, (arguments, _) in calls.items():
            model = modeled["_wide_" + name]
            assert model["status"] == "modeled", (architecture, name, model["diagnostics"])
            assert model["valueBits"] == 64
            assert all(row["address"] in ins for row in model["lines"])
            assert all(entry["width"] == 64 for entry in model["ssa"])
            named_inputs = {"arm64": ["x0", "x1"], "x86_64": ["rdi", "rsi"]}[architecture]
            assert model["inputs"] == named_inputs[:len(arguments.split(",")) if arguments else 0]
            signature = ", ".join("uint64_t in_" + x for x in model["inputs"]) or "void"
            code.append(f"extern uint64_t wide_{name}({signature});")
            code.append(f"static uint64_t lift_{name}({signature}){{")
            code.extend(row["text"] for row in model["lines"])
            code.append("}")
        assert "0xfedc89ab00000def" in {
            entry["constant"] for entry in modeled["_wide_constant"]["ssa"]
        }
        assert any(definition["op"] == "phi" for definition in modeled["_wide_signed"]["ssa"])
        assert modeled["_wide_ambiguous"]["status"] == "partial"
        assert any("one width" in diagnostic["reason"]
                   for diagnostic in modeled["_wide_ambiguous"]["diagnostics"])
        code += [
            "int main(void) {",
            "const uint64_t sign=UINT64_C(1)<<63; const uint32_t sign32=UINT32_C(1)<<31;",
            "const uint64_t samples[]={0,1,0x7fffffff,0x80000000,0x100000000,"
            "0x7fffffffffffffff,0x8000000000000000,0xfedc89ab00000def,UINT64_MAX};",
            "for(int i=0;i<9;i++) for(int j=0;j<9;j++){",
            "uint64_t x=samples[i],y=samples[j];",
        ]
        for code_index, (name, (arguments, expected)) in enumerate(calls.items(), 1):
            code.append(f"if(wide_{name}({arguments})!=({expected}) || "
                        f"lift_{name}({arguments})!=({expected})) return {code_index};")
        code += ["}", "return 0;", "}"]
        source, program = folder / "semantic_check.c", folder / "semantic_check"
        source.write_text("\n".join(code))
        if architecture == "arm64" or subprocess.run(
            ["/usr/bin/arch", "-x86_64", "/usr/bin/true"], capture_output=True
        ).returncode == 0:
            execute("clang", "-O2", "-arch", architecture, source, fixture, "-o", program)
            execute(program)
            print(f"PASS {architecture} 648 machine/reconstructed/expected comparisons")
        else:
            # Rosetta is optional. Run the x86-derived C against the same oracle
            # and report the absent original-machine execution independently.
            source.write_text("\n".join(
                line.replace("if(wide_", "if(lift_") for line in code
            ))
            execute("clang", "-O2", source, "-o", program)
            execute(program)
            print("PASS x86_64 648 reconstructed/expected comparisons (Rosetta unavailable)")

    cpp = folder / "demangle.cpp"
    obj = folder / "demangle.o"
    cpp.write_text(
        "namespace ghost_fixture { unsigned long long multiply("
        "unsigned long long a, unsigned long long b) { return a*b; } }\n"
    )
    execute("clang++", "-arch", "arm64", "-O2", "-c", cpp, "-o", obj)
    report = json.loads(execute(cli, obj))
    for key in ("symbols", "functions"):
        symbol = next(entry for entry in report[key] if "ghost_fixture" in entry["name"])
        assert symbol["name"].startswith("__Z"), symbol
        assert symbol["demangledName"] == (
            "ghost_fixture::multiply(unsigned long long, unsigned long long)"
        ), symbol

print("PASS exact 64-bit constants, provenance, phi, mixed flag diagnostics and Itanium symbol demangling")
