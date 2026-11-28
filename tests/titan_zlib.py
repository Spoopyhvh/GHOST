"""Paired offline evaluation of the pinned zlib checksum and wrapper modules."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import random
import re
import subprocess
import tarfile
import tempfile
import time

CLANG = "/usr/bin/clang"
PIN = "9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23"
MODULES = ("adler32.c", "compress.c", "uncompr.c")
SUBSET = {"adler32.c": ("adler32_combine", "adler32_combine64"), "compress.c": ("compressBound",),
          "uncompr.c": ()}
CARRIERS = {"x0": "a", "x1": "b", "x2": "c", "w0": "a", "w1": "b", "w2": "c",
            "rdi": "a", "rsi": "b", "rdx": "c", "edi": "a", "esi": "b", "edx": "c"}


def run(args, **kwargs):
    return subprocess.run(args, capture_output=True, check=True, timeout=60, **kwargs)


def samples(name):
    rng = random.Random(name)
    bounds = [0, 1, 65520, 65521, 2**31, 2**32-1, 2**32, 2**63-1, 2**63, 2**64-1]
    return [(a, b, c) for a in bounds for b in bounds for c in bounds] + [
        tuple(rng.getrandbits(64) for _ in range(3)) for _ in range(256)]


def validate(tmp, arch, obj, name, fn):
    model = fn["semantic"]
    if model["status"] != "modeled":
        return {"status": "declined"}
    if any(reg not in CARRIERS for reg in model["inputs"]):
        return {"status": "unusable-input", "inputs": model["inputs"]}
    args = [CARRIERS[reg] for reg in model["inputs"]]
    bits = model["valueBits"]
    params = ", ".join(f"uint{bits}_t in_{reg}" for reg in model["inputs"]) or "void"
    arity = 1 if name == "compressBound" else 3
    proto = "unsigned long" if arity == 1 else "unsigned long, unsigned long, int64_t"
    call = "a" if arity == 1 else "a, b, (int64_t)c"
    source = ["#include <stdio.h>", "#include <stdint.h>", "#include <inttypes.h>",
              f"extern unsigned long {name}({proto});",
              f"static uint{bits}_t lifted({params}) {{"]
    source.extend(line["text"] for line in model["lines"])
    source.extend(["}", "int main(void) { uint64_t a,b,c;",
                   'while(scanf("%" SCNx64 " %" SCNx64 " %" SCNx64, &a,&b,&c)==3) {',
                   f"uint64_t expected={name}({call}), actual=lifted({', '.join(args)});",
                   'printf("%" PRIx64 " %" PRIx64 "\\n", expected,actual); } return 0; }'])
    src, exe = tmp / "oracle.c", tmp / "oracle"
    src.write_text("\n".join(source))
    try:
        run([CLANG, "-arch", arch, "-O1", "-fsanitize=undefined", "-fsanitize-trap=undefined",
             src, obj, "-lz", "-o", exe])
        vectors = samples(name)
        data = "".join(f"{a:x} {b:x} {c:x}\n" for a, b, c in vectors)
        lines = run([exe], text=True, input=data).stdout.splitlines()
    except subprocess.CalledProcessError as e:
        return {"status": "harness-failure", "exit": e.returncode, "error": str(e.stderr)[:1024]}
    if len(lines) != len(vectors):
        return {"status": "incomplete-run", "lines": len(lines)}
    for index, line in enumerate(lines):
        expected, actual = (int(x, 16) for x in line.split())
        if expected != actual:
            return {"status": "incorrect", "inputs": vectors[index], "expected": expected, "actual": actual}
    return {"status": "sample-validated", "comparisons": len(lines)}


def analyze(cli, obj, arch, module, symbols, llvm_starts, tmp):
    start = time.perf_counter_ns()
    report = json.loads(run([cli, obj]).stdout)
    elapsed = (time.perf_counter_ns() - start) / 1e6
    decode_starts = {int(ins["address"], 16) for ins in report["instructions"]}
    consensus = {"llvmStarts": len(llvm_starts), "ghostStarts": len(decode_starts),
                 "intersection": len(llvm_starts & decode_starts),
                 "matching": sorted(llvm_starts & decode_starts),
                 "onlyLLVM": sorted(llvm_starts - decode_starts),
                 "onlyGhost": sorted(decode_starts - llvm_starts)}
    addresses = {int(fn["address"], 16) for fn in report["functions"]}
    by_addr = {int(fn["address"], 16): fn for fn in report["functions"]}
    matched = symbols.keys() & addresses
    status = Counter(by_addr[addr]["semantic"]["status"] for addr in matched)
    ops = [op for addr in matched for op in by_addr[addr]["semantic"]["ir"] if op["reachable"]]
    by_name = {n: a for a, names in symbols.items() for n in names}
    subset = {}
    for name in SUBSET[module]:
        addr = by_name["_" + name]
        subset[name] = validate(tmp, arch, obj, name, by_addr[addr]) if addr in matched else {"status": "missing"}
    return {"referenceStarts": len(symbols), "reportedStarts": len(addresses), "matchingStarts": len(matched),
            "functionStartAddresses": {"matching": sorted(matched), "onlyReference": sorted(symbols.keys() - addresses),
                                       "onlyGhost": sorted(addresses - symbols.keys())},
            "instructionStartAgreement": consensus, "statuses": status, "reachableIRRows": len(ops), "opaqueReachableIRRows": sum(
                op["op"] == "opaque" for op in ops), "cliWallMsIncludingJSON": elapsed, "subset": subset}


def stage_sources(path, tmp):
    names = sorted((*MODULES, "zlib.h", "zconf.h", "zutil.h", "LICENSE"))
    if path.is_dir():
        files = {name: (path / name).read_bytes() for name in names}
    else:
        if sha256(path.read_bytes()).hexdigest() != PIN:
            raise ValueError("unexpected upstream zlib archive SHA-256")
        with tarfile.open(path, "r:gz") as archive:
            files = {name: archive.extractfile("zlib-1.3.1/" + name).read() for name in names}
    digest = sha256()
    for name, data in files.items():
        digest.update(name.encode() + bytes(1) + sha256(data).digest())
    if digest.hexdigest() != "a49a9e8204d2e8cae9a1171949b2ca6dc656482392d6c80688de665b5339511a":
        raise ValueError("zlib source subset differs from the pinned archive")
    for name, data in files.items():
        (tmp / name).write_bytes(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("corpus", "baseline", "candidate", "output"):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    engines = {"baseline": args.baseline.resolve(), "candidate": args.candidate.resolve()}
    rows = []
    with tempfile.TemporaryDirectory(prefix="ghost-zlib-") as temp:
        tmp = Path(temp)
        stage_sources(args.corpus, tmp)
        for arch in ("arm64", "x86_64"):
            for opt in ("-O0", "-O1", "-O2"):
                for module in MODULES:
                    obj = tmp / "fixture.o"
                    run([CLANG, "-arch", arch, opt, "-c", tmp / module, "-o", obj])
                    symbols = {}
                    nm = run(["/usr/bin/nm", "-nm", obj], text=True).stdout
                    for line in nm.splitlines():
                        hit = re.fullmatch(r"([0-9a-fA-F]+) \(__TEXT,__text\) .* ([_][^ ]+)", line)
                        if hit:
                            symbols.setdefault(int(hit[1], 16), []).append(hit[2])
                    if not symbols:
                        raise ValueError(f"missing symbol reference for {module}")
                    llvm_text = run(["/usr/bin/otool", "-arch", arch, "-tv", obj], text=True).stdout
                    llvm_starts = {int(a, 16) for a in re.findall(r"^([0-9a-fA-F]{16})\s", llvm_text, re.M)}
                    if not llvm_starts:
                        raise ValueError(f"missing LLVM disassembly for {module}")
                    row = {"architecture": arch, "optimization": opt, "module": module,
                           "objectSHA256": sha256(obj.read_bytes()).hexdigest()}
                    for key, cli in engines.items():
                        row[key] = analyze(cli, obj, arch, module, symbols, llvm_starts, tmp)
                    rows.append(row)
    result = {"archiveSHA256": PIN, "compiler": run([CLANG, "--version"], text=True).stdout.splitlines()[0],
              "cliSHA256": {k: sha256(v.read_bytes()).hexdigest() for k, v in engines.items()}, "rows": rows}
    args.output.write_text(json.dumps(result, indent=2) + "\n")
    return int(any(check["status"] not in ("declined", "sample-validated", "missing") for row in rows
                   for key in engines for check in row[key]["subset"].values()))


if __name__ == "__main__":
    raise SystemExit(main())
