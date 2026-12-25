"""Measure omitted caller-visible writes without changing GHOST or its reports."""
import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess


def register(name, arm):
    if arm:
        if re.fullmatch(r"[wx]\d+", name):
            return "x" + name[1:]
        return {"nzcv": "flags", "fp": "x29", "lr": "x30"}.get(name, name)
    if name in ("flags", "eflags", "rflags"):
        return "flags"
    if re.fullmatch(r"r(?:[89]|1[0-5])[dwb]?", name):
        return name.rstrip("dwb")
    if re.fullmatch(r"[er]?(?:[abcd]x|[sd]i|[bs]p)", name):
        return "r" + name[-2:]
    if re.fullmatch(r"[abcd][lh]", name):
        return "r" + name[0] + "x"
    return {"sil": "rsi", "dil": "rdi", "bpl": "rbp", "spl": "rsp"}.get(name, name)


def first_reads(code, pc, live, bounds, arm):
    """Walk local direct edges. A call, unknown instruction or write ends the evidence."""
    todo = [(pc, live, False)]
    seen, found = set(), {}
    while todo:
        pc, pending, branched = todo.pop()
        if not pending or not bounds[0] <= pc < bounds[1] or pc not in code:
            continue
        ins = code[pc]
        if ins["flow"] in ("call", "unknown", "return"):
            continue
        active = {r for r in pending if (pc, r, branched) not in seen}
        if not active:
            continue
        seen.update((pc, r, branched) for r in active)
        reads = {register(r, arm) for r in ins["reads"]}
        writes = {register(r, arm) for r in ins["writes"]}
        parts = ins["operands"].split(", ")
        if arm and ins["mnemonic"] in ("lsr", "lsl", "asr", "ror", "ubfx", "sbfx", "ubfiz", "sbfiz"):
            # Some decoded aliases list the overwritten destination as a read.
            reads = {register(r, True) for r in parts[1:] if not r.startswith("#")}
        if ins["mnemonic"] in ("xor", "eor", "sub") and len(parts) == (3 if arm else 2) and parts[-1] == parts[-2]:
            reads.discard(register(parts[-1], arm))
        for r in active & reads:
            if r not in found or (found[r][1] and not branched):
                found[r] = (pc, branched)
        rest = active - reads - writes
        if ins["flow"] == "next":
            todo.append((pc + ins["size"], rest, branched))
        elif ins["flow"] in ("jump", "conditional"):
            if "target" in ins:
                todo.append((int(ins["target"], 16), rest, True))
            if ins["flow"] == "conditional":
                todo.append((pc + ins["size"], rest, True))
    return found


def audit(report, arm):
    code = {int(i["address"], 16): i for i in report["instructions"]}
    calls = defaultdict(list)
    ranges = [(int(f["address"], 16), int(f["end"], 16)) for f in report["functions"]]
    for pc, ins in code.items():
        if ins["flow"] == "call" and "target" in ins:
            owners = [s for s in ranges if s[0] <= pc < s[1]]
            if len(owners) == 1:
                calls[int(ins["target"], 16)].append((pc, owners[0]))
    results = {"modeled": 0, "directly_called": 0, "not_straight_line": 0, "candidates": {}}
    ignored = {"x0", "x29", "x30", "sp", "wsp", "wzr", "xzr"} if arm else {"rax", "rbp", "rsp", "rip"}
    for f in report["functions"]:
        if f["semantic"]["status"] != "modeled":
            continue
        results["modeled"] += 1
        start, end = int(f["address"], 16), int(f["end"], 16)
        if not calls[start]:
            continue
        results["directly_called"] += 1
        live, pc = {}, start
        while pc < end and pc in code and code[pc]["flow"] == "next":
            ins = code[pc]
            for name in ins["writes"]:
                reg = register(name, arm)
                if reg not in ignored and re.fullmatch(r"flags|x\d+|r(?:[abcd]x|[sd]i|\d+)", reg):
                    live[reg] = pc
            pc += ins["size"]
        if pc >= end or pc not in code or code[pc]["flow"] != "return":
            results["not_straight_line"] += 1
            continue
        # A declaration initialized from entry is not a write. Count only a
        # final destination missing from the emitted scalar statements.
        lines = next((f[k] for k in ("integerLeafLines", "stackFunctionLines", "bufferFunctionLines",
                                    "floatingPointLines") if f.get(k)), f["semantic"]["lines"])
        for line in lines:
            m = re.match(r"\s*(\w+)\s*=(?!=)", line["text"])
            if m:
                reg = register(m[1], arm)
                if reg in live and int(line["address"], 16) == live[reg]:
                    del live[reg]
        witnesses = {}
        for call, bounds in calls[start]:
            for r, (read, branch) in first_reads(code, call + code[call]["size"], set(live), bounds, arm).items():
                if r not in witnesses or (witnesses[r]["via_branch"] and not branch):
                    witnesses[r] = dict(write=hex(live[r]), call=hex(call), read=hex(read), via_branch=branch)
        if witnesses:
            results["candidates"][hex(start)] = witnesses
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("programs", nargs="+", type=Path, help="thin Mach-O images")
    parser.add_argument("--cli", type=Path, default=Path("dist/GhostCLI"))
    args = parser.parse_args()
    results = {}
    for p in args.programs:
        raw = p.read_bytes()
        if raw[:4] != bytes.fromhex("cffaedfe"):
            raise SystemExit(f"{p} requires a thin little-endian 64-bit image")
        arch = {0x100000c: "arm64", 0x1000007: "x86_64"}[int.from_bytes(raw[4:8], "little")]
        report = json.loads(subprocess.check_output([args.cli, p, "auto", "0", "65536", "--best-effort"]))
        key = p.parent.name if p.name == "program" else p.name
        if key in results:
            raise SystemExit("duplicate program name " + key)
        results[key] = dict(arch=arch, sha256=sha256(raw).hexdigest(), **audit(report, arch == "arm64"))
    print(json.dumps(results, sort_keys=True, indent=2))


if __name__ == "__main__":
    main()
