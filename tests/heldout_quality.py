"""Measure an independent checked-in source corpus against clang and LLVM."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
HOLDOUT = ROOT / "fixtures" / "holdout" / "metrics.c"
ABI_ARGUMENTS = {
    "arm64": {"w0": "a", "w1": "b", "x0": "a", "x1": "b"},
    "x86_64": {"edi": "a", "esi": "b", "rdi": "a", "rsi": "b"},
}


def run(*argv):
    return subprocess.check_output(argv, text=True, timeout=30)


def inspect(cli, binary):
    with tempfile.TemporaryFile() as output, tempfile.TemporaryFile() as errors:
        before = time.perf_counter()
        process = subprocess.Popen([cli, binary], stdout=output, stderr=errors)
        timeout = threading.Timer(30, process.kill)
        timeout.start()
        try:
            _, status, usage = os.wait4(process.pid, 0)
        finally:
            timeout.cancel()
        process.returncode = os.waitstatus_to_exitcode(status)
        wall = (time.perf_counter() - before) * 1000
        errors.seek(0); output.seek(0)
        if process.returncode:
            raise RuntimeError(errors.read().decode(errors="replace"))
        return json.load(output), {"wallMs": round(wall, 3), "peakRSSBytes": usage.ru_maxrss}


def overlap(predicted, true):
    yes = len(predicted & true)
    return {
        "correct": yes, "reported": len(predicted), "expected": len(true),
        "precision": round(yes / len(predicted), 4) if predicted else None,
        "recall": round(yes / len(true), 4) if true else None,
    }


def instruction_name(word):
    # LLVM generally appends AT&T operand suffixes; compare the same operation.
    return re.sub(r"^(mov|add|sub|cmp|test|xor|and|or|lea|ret|push|pop|imul|inc|dec|nop|shl|shr|sar|jmp)[bwlq]$", r"\1", word)


def flow_metrics(report, reference, symbol_starts):
    """Check local, explicitly represented branch and fallthrough edges."""
    addresses = sorted(reference)
    actual = {
        (int(edge["from"], 16), int(edge["to"], 16), edge["kind"])
        for fn in report["functions"] for edge in fn["cfg"]["edges"]
    }
    expected = set()
    for index, start in enumerate(symbol_starts):
        end = symbol_starts[index + 1] if index + 1 < len(symbol_starts) else float("inf")
        pcs = [address for address in addresses if start <= address < end]
        targets = {start}
        transfers = {}
        for i, address in enumerate(pcs):
            name, operands = reference[address]
            conditional = name.startswith(("b.", "cb", "tb")) or (
                name.startswith("j") and name not in {"jmp", "jmpq"}
            )
            direct = conditional or name in {"b", "jmp", "jmpq"}
            if not direct:
                if name in {"ret", "retq", "br", "ud2", "brk"} and i + 1 < len(pcs):
                    targets.add(pcs[i + 1])
                continue
            if i + 1 < len(pcs):
                targets.add(pcs[i + 1])
            match = re.search(r"0x([a-fA-F0-9]+)\s*<", operands)
            if match and int(match[1], 16) in pcs:
                dest = int(match[1], 16)
                targets.add(dest)
                transfers[address] = (dest, conditional)
            else:
                transfers[address] = (None, conditional)
        block = start
        for i, address in enumerate(pcs):
            if address in targets:
                block = address
            name, _ = reference[address]
            dest, conditional = transfers.get(address, (None, False))
            if dest is not None:
                expected.add((block, dest, "branch"))
            if i + 1 < len(pcs) and pcs[i + 1] in targets and (
                address in transfers and conditional or
                address not in transfers and name not in {"ret","retq","br","ud2","brk"}
            ):
                expected.add((block, pcs[i + 1], "fallthrough"))
    return overlap(actual, expected)


def native_checks(directory, report, arch, optimization):
    generated = ["#include <stdint.h>",
                 "extern uint64_t held_words(uint64_t,uint32_t);",
                 "extern uint32_t held_gate(uint32_t,uint32_t);",
                 "extern uint32_t held_loop(uint32_t);"]
    cases = {
        "_held_words": ("uint64_t", "held_words(a,(uint32_t)b)"),
        "_held_gate": ("uint32_t", "held_gate((uint32_t)a,(uint32_t)b)"),
        "_held_loop": ("uint32_t", "held_loop((uint32_t)a & 15u)"),
    }
    caller = []
    classes = {}
    for fn in report["functions"]:
        if fn["name"] not in cases:
            continue
        semantic = fn["semantic"]
        status = semantic["status"]
        if status != "modeled":
            classes[fn["name"]] = status
            continue
        typ, reference = cases[fn["name"]]
        names = semantic["inputs"]
        if not all(name in ABI_ARGUMENTS[arch] for name in names):
            classes[fn["name"]] = "unsupported-entry-carriers"
            continue
        name = fn["name"][1:]
        width = semantic["valueBits"]
        generated += [
            f"static {typ} lifted_{name}(" +
            ", ".join(f"uint{width}_t in_{reg}" for reg in names) + ") {",
            *[line["text"] for line in semantic["lines"]], "}",
        ]
        params = [ABI_ARGUMENTS[arch][reg] for reg in names]
        if name == "held_loop":
            params = [expression + " & 15u" for expression in params]
        caller.append((name, f"lifted_{name}(" + ",".join(params) + ") == " + reference))
    generated += [
        "#include <stdio.h>",
        "int main(void) {",
        " uint64_t v[] = {0,1,3,124,125,255,0xffffffffu,0x8000000000000000ull,0xffffffffffffffffull};",
    ]
    for name, comparison in caller:
        generated += [
            "{ unsigned pass = 0, fail = 0;",
            " for (unsigned i=0; i<9; ++i) for (unsigned j=0; j<9; ++j) {",
            "  uint64_t a=v[i], b=v[j];",
            f"  if ({comparison}) ++pass; else ++fail;",
            " }",
            f' printf("{name} %u %u\\n",pass,fail); }}',
        ]
    generated += ["return 0;", "}"]
    c = directory / "verify.c"
    c.write_text("\n".join(generated))
    runner = directory / "verify"
    run("/usr/bin/clang", "-O" + optimization, str(c), str(HOLDOUT), "-o", str(runner))
    for line in run(runner).splitlines():
        name, ok, failure = line.split()
        classes["_" + name] = {"matches": int(ok), "incorrect": int(failure)}
    return classes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cli", type=Path, default=ROOT / "dist" / "GhostCLI")
    cli = parser.parse_args().cli.resolve()
    rows = []
    with tempfile.TemporaryDirectory(prefix="ghost-heldout-") as tmp:
        directory = Path(tmp)
        for isa in ABI_ARGUMENTS:
            for optimization in ("1", "2"):
                binary = directory / "holdout.o"
                frame = "-fomit-frame-pointer" if isa == "arm64" else "-fno-omit-frame-pointer"
                run("/usr/bin/clang", "-arch", isa, "-O" + optimization, frame,
                    "-fno-stack-protector", "-c", str(HOLDOUT), "-o", str(binary))
                report, resources = inspect(cli, binary)
                words = run("/usr/bin/xcrun", "llvm-nm", "--defined-only", "--format=posix", str(binary))
                oracle = {int(a, 16) for a in re.findall(r"^_held_\w+ T ([\da-fA-F]+) ", words, re.M)}
                listing = run("/usr/bin/xcrun", "llvm-objdump", "--disassemble",
                              "--no-show-raw-insn", str(binary))
                reference = {
                    int(address, 16): (instruction_name(name), operands)
                    for address, name, operands in re.findall(
                        r"^\s*([\da-fA-F]+):\s+(\S+)([^\n]*)$", listing, re.M
                    )
                }
                raw = {int(i["address"], 16): instruction_name(i["mnemonic"])
                       for i in report["instructions"]}
                rows.append({
                    "isa": isa, "optimization": optimization,
                    "functions": overlap({int(f["address"], 16) for f in report["functions"]}, oracle),
                    "instructionBoundaries": overlap(set(raw), set(reference)),
                    "mnemonicMatches": sum(raw.get(pc) == name for pc, (name, _) in reference.items()),
                    "mnemonicTotal": len(reference),
                    "directFlow": flow_metrics(report, reference, sorted(oracle)),
                    "decompiler": {f["name"]: f["semantic"]["status"] for f in report["functions"]},
                    "reconstructedExecution": native_checks(directory, report, isa, optimization),
                    "resources": resources,
                })
    print(json.dumps({"corpus": str(HOLDOUT.relative_to(ROOT)), "results": rows}, indent=2))


if __name__ == "__main__":
    main()
