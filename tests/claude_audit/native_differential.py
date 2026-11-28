#!/usr/bin/env python3
"""Independent native decompiler differential harness (GHOST 9.1 audit).

Written for the 9.1 independent audit without reference to the 9.0 fixtures.
A seeded generator produces scalar C functions (mixed widths, signedness,
casts, constant shifts, ternaries, nested branches, bounded loops). Each is
compiled for arm64 and x86_64 at -O0/-O1/-O2/-Os. GhostCLI analyzes each
object. Every function that GHOST reports as "modeled" has its emitted
pseudocode compiled into a C function and executed against the original
native function on boundary and random inputs. x86_64 runs under Rosetta.

Classification for every (function, arch, opt) build:
  complete-correct   modeled and every sample matched native execution
  correct-partial-projection  modeled in the low 32-bit projection of a 64-bit
                     return; every sample matched on the projected bits
  partial            GHOST declined (status partial) and published no code
  unsupported        no analysis row for the symbol or an empty function
  incorrect          modeled, but at least one sample disagreed with native

Usage: tests/claude_audit/native_differential.py [--seed N] [--count N] [--out FILE]
"""
import argparse
import json
import os
import random
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CLI = os.environ.get("GHOST_TEST_CLI", str(ROOT / "dist/GhostCLI"))
ARCHES = ["arm64", "x86_64"]
OPTS = ["-O0", "-O1", "-O2", "-Os"]
TYPES = ["uint32_t", "int32_t", "uint64_t", "int64_t"]
BITS = {"uint32_t": 32, "int32_t": 32, "uint64_t": 64, "int64_t": 64,
        "uint8_t": 8, "int8_t": 8, "uint16_t": 16, "int16_t": 16}
BOUNDARY = [0, 1, 2, 3, 7, 0x7f, 0x80, 0xff, 0x100, 0x7fff, 0x8000, 0xffff,
            0x7fffffff, 0x80000000, 0xffffffff, 0x100000000, 0x1ffffffff,
            0x7fffffffffffffff, 0x8000000000000000, 0xffffffffffffffff,
            0xfffffffffffffffe, 0x123456789abcdef0, 0xdeadbeef]
M64 = (1 << 64) - 1


class Gen:
    def __init__(self, rng):
        self.r = rng

    def const(self, t):
        r = self.r
        choice = r.random()
        if choice < 0.4:
            v = r.choice([0, 1, 2, 3, 5, 7, 8, 15, 16, 31, 255, 256, 0x7fff,
                          0xffff, 0x7fffffff, 0x80000000, 0xffffffff])
        elif choice < 0.7:
            v = r.randrange(0, 1 << 12)
        else:
            v = r.getrandbits(BITS[t])
        suffix = "ull" if BITS[t] == 64 else "u"
        return f"(({t}){v}{suffix})"

    def expr(self, t, params, depth):
        r = self.r
        if depth <= 0 or r.random() < 0.25:
            if r.random() < 0.75:
                name, pt = r.choice(params)
                return f"(({t}){name})"
            return self.const(t)
        k = r.random()
        a = self.expr(t, params, depth - 1)
        if k < 0.45:
            op = r.choice(["+", "-", "*", "&", "|", "^", "+", "-", "^"])
            b = self.expr(t, params, depth - 1)
            return f"({a} {op} {b})"
        if k < 0.58:
            # constant shifts stay inside the type width (no UB)
            s = r.randrange(0, BITS[t])
            op = r.choice(["<<", ">>"])
            if op == "<<" and t.startswith("int"):
                return f"(({t})((u{t}){a} << {s}))"
            return f"({a} {op} {s})"
        if k < 0.68:
            narrow = r.choice(["uint8_t", "int8_t", "uint16_t", "int16_t",
                               "uint32_t", "int32_t"])
            return f"(({t})({narrow}){a})"
        if k < 0.75:
            return f"(~{a})"
        if k < 0.80 and not t.startswith("int"):
            return f"(-{a})"
        # comparison-driven ternary
        ct = r.choice(TYPES)
        x = self.expr(ct, params, depth - 2)
        y = self.expr(ct, params, depth - 2)
        cmp = r.choice(["<", "<=", ">", ">=", "==", "!="])
        b = self.expr(t, params, depth - 1)
        return f"(({x}) {cmp} ({y}) ? {a} : {b})"

    def body(self, ret, params, depth):
        r = self.r
        lines = []
        locals_ = list(params)
        nlocals = r.randrange(0, 3)
        for i in range(nlocals):
            lt = r.choice(TYPES)
            lines.append(f"  {lt} v{i} = {self.expr(lt, locals_, depth)};")
            locals_.append((f"v{i}", lt))
        shape = r.random()
        if shape < 0.25 and locals_:
            ct = r.choice(TYPES)
            cmp = r.choice(["<", "<=", ">", ">=", "==", "!="])
            lines.append(f"  if ({self.expr(ct, locals_, 2)} {cmp} {self.expr(ct, locals_, 1)}) {{")
            if r.random() < 0.5:
                ct2 = r.choice(TYPES)
                lines.append(f"    if ({self.expr(ct2, locals_, 1)} < {self.expr(ct2, locals_, 1)}) return {self.expr(ret, locals_, depth)};")
            lines.append(f"    return {self.expr(ret, locals_, depth)};")
            lines.append("  }")
        elif shape < 0.35:
            lt = r.choice(TYPES)
            lines.append(f"  {lt} acc = {self.expr(lt, locals_, 1)};")
            n = r.randrange(1, 6)
            lines.append(f"  for (unsigned i = 0; i < ({n}u + ((unsigned)a & 3u)); i++) acc = {self.expr(lt, locals_ + [('acc', lt), ('i', 'uint32_t')], 2)};")
            locals_.append(("acc", lt))
        lines.append(f"  return {self.expr(ret, locals_, depth)};")
        return lines

    def function(self, name):
        r = self.r
        n = r.randrange(1, 4)
        params = [(p, r.choice(TYPES)) for p in "abc"[:n]]
        ret = r.choice(TYPES)
        depth = r.randrange(1, 4)
        proto = ", ".join(f"{t} {p}" for p, t in params)
        src = [f"__attribute__((noinline)) {ret} {name}({proto}) {{",
               *self.body(ret, params, depth), "}"]
        return {"name": name, "ret": ret, "params": params, "source": "\n".join(src)}


def run(args, **kw):
    return subprocess.run(args, capture_output=True, text=True, timeout=120, **kw)


HEADER = "#include <stdint.h>\n#include <stdio.h>\n"
REGS = {"arm64": ["x0", "x1", "x2"], "x86_64": ["rdi", "rsi", "rdx"]}
LOWS = {"arm64": ["w0", "w1", "w2"], "x86_64": ["edi", "esi", "edx"]}


def carrier_index(arch, reg):
    if reg in REGS[arch]:
        return REGS[arch].index(reg)
    if reg in LOWS[arch]:
        return LOWS[arch].index(reg)
    return None


def evaluate(funcs, arch, opt, work, rng):
    src = work / f"gen.c"
    src.write_text(HEADER + "\n\n".join(f["source"] for f in funcs) + "\n")
    obj = work / f"gen-{arch}{opt}.o"
    c = run(["clang", "-arch", arch, opt, "-fno-stack-protector", "-c", str(src), "-o", str(obj)])
    if c.returncode:
        raise RuntimeError(c.stderr)
    out = run([CLI, str(obj)])
    if out.returncode:
        raise RuntimeError("GhostCLI failed: " + out.stderr[:400])
    report = json.loads(out.stdout)
    by_name = {f["name"]: f for f in report["functions"]}
    results = {}
    recon = [HEADER]
    checks = []
    samples = [(a, b, c) for a in BOUNDARY[::3] for b in BOUNDARY[1::4] for c in (0, 0xffffffff, 0x8000000000000001)]
    samples += [(rng.getrandbits(64), rng.getrandbits(64), rng.getrandbits(64)) for _ in range(160)]
    samples += [(rng.getrandbits(8), rng.getrandbits(8), rng.getrandbits(3)) for _ in range(40)]
    for f in funcs:
        row = by_name.get("_" + f["name"])
        if not row or not row.get("semantic"):
            results[f["name"]] = {"class": "unsupported", "why": "no function row"}
            continue
        s = row["semantic"]
        if s["status"] != "modeled":
            results[f["name"]] = {"class": "partial", "diagnostics": s.get("diagnostics", [])[:3]}
            continue
        vb = s["valueBits"]
        idx = [carrier_index(arch, reg) for reg in s["inputs"]]
        if any(i is None for i in idx):
            results[f["name"]] = {"class": "incorrect", "why": "modeled with non-argument input " + ",".join(s["inputs"])}
            continue
        retbits = BITS[f["ret"]]
        cmpbits = min(retbits, vb)
        mask = (1 << cmpbits) - 1
        proto = ", ".join(f"uint{vb}_t in_{reg}" for reg in s["inputs"]) or "void"
        recon.append(f"static uint64_t lift_{f['name']}({proto}) {{")
        recon += [l["text"] for l in s["lines"]]
        recon.append("}")
        recon.append(f"extern uint64_t {f['name']}(uint64_t, uint64_t, uint64_t);")
        vals = ["a", "b", "c"]
        args = ", ".join(f"(uint{vb}_t){vals[i]}" for i in idx)
        checks.append((f["name"], mask, args))
        # A low-word reconstruction of a 64-bit return is correct but partial.
        cls = "correct-partial-projection" if retbits > vb else "complete-correct"
        results[f["name"]] = {"class": cls, "valueBits": vb, "style": s["style"],
                              "memoryModel": s["memoryModel"]}
    if checks:
        body = ["int main(void) {", "  static const uint64_t S[][3] = {"]
        body += [f"    {{{a}ull, {b}ull, {c}ull}}," for a, b, c in samples]
        body += ["  };", "  for (unsigned k = 0; k < sizeof S / sizeof S[0]; k++) {",
                 "    uint64_t a = S[k][0], b = S[k][1], c = S[k][2];"]
        for name, mask, args in checks:
            body.append(f"    {{ uint64_t n = {name}(a, b, c) & {mask}ull, l = lift_{name}({args}) & {mask}ull;"
                        f" if (n != l) printf(\"MISMATCH {name} %llu %llu %llu native=%llu lift=%llu\\n\","
                        f" (unsigned long long)a, (unsigned long long)b, (unsigned long long)c,"
                        f" (unsigned long long)n, (unsigned long long)l); }}")
        body += ["  }", "  return 0;", "}"]
        harness = work / f"h-{arch}{opt}.c"
        harness.write_text("\n".join(recon + body) + "\n")
        exe = work / f"h-{arch}{opt}"
        c = run(["clang", "-arch", arch, "-O0", "-w", str(harness), str(obj), "-o", str(exe)])
        if c.returncode:
            raise RuntimeError("reconstruction failed to compile: " + c.stderr[:2000])
        r = run([str(exe)])
        if r.returncode:
            raise RuntimeError(f"harness crashed {r.returncode}: {r.stderr[:400]}")
        for line in r.stdout.splitlines():
            if line.startswith("MISMATCH"):
                name = line.split()[1]
                res = results[name]
                res["class"] = "incorrect"
                res.setdefault("examples", [])
                if len(res["examples"]) < 3:
                    res["examples"].append(line)
    return results


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=lambda s: int(s, 0), default=0x91C1A0DE)
    ap.add_argument("--count", type=int, default=120)
    ap.add_argument("--out")
    ap.add_argument("--keep")
    a = ap.parse_args()
    rng = random.Random(a.seed)
    gen = Gen(rng)
    funcs = [gen.function(f"cf{i}") for i in range(a.count)]
    summary = {"seed": hex(a.seed), "functions": a.count, "cli": CLI, "builds": {}, "counts": {}}
    incorrect = []
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(a.keep) if a.keep else Path(tmp)
        work.mkdir(parents=True, exist_ok=True)
        for arch in ARCHES:
            for opt in OPTS:
                res = evaluate(funcs, arch, opt, work, rng)
                key = arch + opt
                counts = {}
                for name, r in res.items():
                    counts[r["class"]] = counts.get(r["class"], 0) + 1
                    if r["class"] == "incorrect":
                        src = next(f["source"] for f in funcs if f["name"] == name)
                        incorrect.append({"build": key, "function": name, **r, "source": src})
                summary["builds"][key] = counts
                for k, v in counts.items():
                    summary["counts"][k] = summary["counts"].get(k, 0) + v
                print(key, counts, flush=True)
    summary["incorrect"] = incorrect
    text = json.dumps(summary, indent=2)
    if a.out:
        Path(a.out).write_text(text + "\n")
    print(json.dumps(summary["counts"]))
    for item in incorrect[:12]:
        print("INCORRECT", item["build"], item["function"], item.get("why") or item["examples"][0])
    return 1 if incorrect else 0


if __name__ == "__main__":
    sys.exit(main())
