"""Compare register-source MOVZX reconstruction with compiled x86-64 instructions."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = Path(os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI"))
CASES = {
    "low_byte": ["movzx eax, dil", "xor rax, rsi"],
    "low_word": ["mov rax, -1", "movzx eax, di", "add rax, rsi"],
    "extended_word": ["mov r9, rdi", "movzx rax, r9w"],
    "extended_byte": ["mov r9, rdi", "movzx rax, r9b"],
    "high_self": ["mov rax, rdi", "movzx eax, ah", "add rax, rsi"],
    "high_other": ["mov rcx, rsi", "movzx eax, ch"],
    "fold": ["mov eax, 0xf00d1234", "movzx eax, ah"],
    "preserves_flags": ["cmp rdi, rsi", "movzx eax, di", "cmova rax, rsi"],
}


def main():
    with tempfile.TemporaryDirectory() as folder:
        tmp = Path(folder)
        asm, obj, src, program = (tmp / name for name in ("input.s", "input.o", "check.c", "check"))
        lines = [".text", ".intel_syntax noprefix"]
        for name, insns in CASES.items():
            lines.extend([f".globl _{name}", f"_{name}:", *insns, "ret"])
        lines.extend([".globl _memory", "_memory:", "movzx eax, byte ptr [rdi]", "ret"])
        asm.write_text("\n".join(lines) + "\n")
        subprocess.run(["clang", "-arch", "x86_64", "-c", asm, "-o", obj], check=True)
        report = json.loads(subprocess.check_output([CLI, obj]))
        models = {fn["name"][1:]: fn["semantic"] for fn in report["functions"]}
        assert models["memory"]["status"] == "partial"
        source = ["#include <stdint.h>"]
        for name in CASES:
            model = models[name]
            assert model["status"] == "modeled", (name, model["diagnostics"])
            source.append(f"extern uint64_t {name}(uint64_t, uint64_t);")
            source.append(f"static uint64_t rebuilt_{name}(uint64_t a, uint64_t b) {{")
            for reg in model["inputs"]:
                arg = {"rdi": "a", "rsi": "b", "edi": "a", "esi": "b"}[reg]
                source.append(f"uint{model['valueBits']}_t in_{reg} = {arg};")
            source.extend(line["text"] for line in model["lines"])
            source.append("}")
        source.extend(["int main(void) {",
                       "uint64_t v[]={0,1,255,256,65535,65536,1ull<<32,1ull<<63,"
                       "0xaabbccddeeff0123ull, UINT64_MAX};",
                       "for (int i=0;i<10;i++) for (int j=0;j<10;j++) {"])
        for i, name in enumerate(CASES, start=1):
            source.append(f"if ({name}(v[i],v[j]) != rebuilt_{name}(v[i],v[j])) return {i};")
        source.append("} return 0; }")
        src.write_text("\n".join(source) + "\n")
        subprocess.run(["clang", "-arch", "x86_64", "-O2", "-fsanitize=undefined",
                        "-fsanitize-trap=undefined", src, obj, "-o", program], check=True)
        subprocess.run([program], check=True)
        proof_check = """
            import { compareNativeProjections } from "./Sources/GhostProof/native.mjs";
            import fs from "node:fs";
            for (const fn of JSON.parse(fs.readFileSync(0))) {
                const carriers = fn.semantic.inputs;
                const result = await compareNativeProjections(fn, fn, carriers, carriers);
                if (result.status !== "unsupported") throw Error(fn.name + ": " + result.status);
            }
        """
        subprocess.run(["node", "--input-type=module", "-e", proof_check], cwd=ROOT,
                       input=json.dumps(report["functions"]), text=True, check=True)
    print("8 x86-64 MOVZX routines, 800 original/reconstructed comparisons, one memory decline")


if __name__ == "__main__":
    main()
