"""Tables from the output of compare.py.

    python3 tests/ghidra_compare/summary.py FULL.json RESULTS.json > RESULTS.md
    python3 tests/ghidra_compare/summary.py --totals - < FULL.json

FULL.json holds the text of every function. RESULTS.json is the same without it.
"""
import collections
import json
from pathlib import Path
import re
import statistics
import sys

TOOLS = ("GHOST", "Ghidra")
TOTALS = sys.argv[1] == "--totals"  # held-out libraries: no line below the total
data = json.loads(sys.stdin.read() if TOTALS else Path(sys.argv[1]).read_text())
functions, programs = data["functions"], data["programs"]
groups = collections.OrderedDict((p, [f for f in functions if f["program"] == p]) for p in programs)


def table(head, rows):
    print("| " + " | ".join(head) + " |\n|" + "---|" + "---:|" * (len(head) - 1))
    for r in [r for r in rows if not TOTALS or r[0] == "**all**" or r[0] in TOOLS]:
        print("| " + " | ".join(str(c) for c in r) + " |")
    print()


def pairs(rows, value):
    """One row per program and a total, with both tools side by side."""
    return [[p] + value(fs) for p, fs in rows.items()] + [["**all**"] + value(functions)]


matched = lambda f, t: bool(f["tools"][t].get("run", {}).get("matched"))
compiled = lambda f, t: bool(f["tools"][t].get("run", {}).get("compiled"))
each = lambda fs, test: [sum(bool(test(f, t)) for f in fs) for t in TOOLS]

print("## Function starts\n\nStripped program as shipped, then the same program linked without its table of function starts.\n")
rows, total = [], collections.Counter()
for p, e in programs.items():
    row = [p, e["starts"]]
    total["n"] += e["starts"]
    for v in ("program", "bare"):
        for t in TOOLS:
            c = e["tools"][t][v]
            row.append(f"{c['found']} / {c['missed']} / {c['extra']}")
            for k in ("found", "missed", "extra"):
                total[v, t, k] += c[k]
    rows.append(row)
rows.append(["**all**", total["n"]] + [" / ".join(str(total[v, t, k]) for k in ("found", "missed", "extra")) for v in ("program", "bare") for t in TOOLS])
table(["program", "starts", "GHOST found/missed/extra", "Ghidra", "GHOST, no table", "Ghidra, no table"], rows)

print("## Bodies\n\nComplete: a body is printed and contains no operation that the tool leaves without a stated meaning.\n")
table(["program", "functions", "GHOST body", "Ghidra body", "GHOST complete", "Ghidra complete"],
      pairs(groups, lambda fs: [len(fs)] + each(fs, lambda f, t: f["tools"][t]["body"]) + each(fs, lambda f, t: f["tools"][t].get("complete"))))

print("## Recompiled and run\n\nOnly functions whose replacement by a wrong one changes the workload's output.\n")
table(["program", "tested", "GHOST compiles", "Ghidra compiles", "GHOST matches", "Ghidra matches", "only GHOST", "only Ghidra"],
      pairs(groups, lambda every: (lambda fs: [len(fs)] + each(fs, compiled) + each(fs, matched) + [
          sum(matched(f, "GHOST") and not matched(f, "Ghidra") for f in fs), sum(matched(f, "Ghidra") and not matched(f, "GHOST") for f in fs)])(
          [f for f in every if f["observable"]])))

print("## Wrong results where both compile\n\nThe same functions for both tools, so neither is judged on functions that the other could not attempt.\n")
wrong = lambda t: lambda f: compiled(f, t) and not matched(f, t)
shared = lambda fs: [f for f in fs if f["observable"] and all(compiled(f, t) for t in TOOLS)]
rate = lambda n, d: f"{n} ({100 * n / d:.1f}%)" if d else "0"
table(["program", "both compile", "GHOST wrong", "Ghidra wrong", "both wrong"],
      pairs(groups, lambda every: (lambda fs: [len(fs)] + [rate(sum(map(wrong(t), fs)), len(fs)) for t in TOOLS] + [
          sum(wrong("GHOST")(f) and wrong("Ghidra")(f) for f in fs)])(shared(every))))

print("## Readability\n\nMean per function, over functions for which both print a body. Register names: distinct names, then uses.\n")
both = lambda fs: [f for f in fs if all(f["tools"][t]["body"] for t in TOOLS)]
mean = lambda fs, k: [f"{statistics.mean(f['tools'][t][k] for f in both(fs)):.1f}" for t in TOOLS]
table(["program", "functions"] + [f"{k} {t}" for k in ("lines", "gotos", "casts", "register names", "register uses") for t in TOOLS],
      pairs(groups, lambda fs: [len(both(fs))] + sum((mean(fs, k) for k in ("lines", "gotos", "casts", "registerNames", "registerUses")), [])))

print("## Arguments and types, against the debug information\n")
rows = []
for t in TOOLS:
    c = collections.Counter()
    for f in functions:
        x = f["tools"][t]
        c["functions"] += 1
        c["params"] += len(f["params"])
        if not x["body"]:
            continue
        p = x["prototype"]
        c["count"] += len(p["params"]) == len(f["params"])
        for mine, real in zip(p["params"], f["params"]):
            c["width"] += mine[1] == real[1]
            c["type"] += mine == real
        c["void"] += (p["returns"][0] == "void") == (f["returns"][0] == "void")
        c["returns"] += p["returns"] == f["returns"]
    rows.append([t] + [f"{c[a]} of {c[b]}" for a, b in (("count", "functions"), ("width", "params"), ("type", "params"), ("void", "functions"), ("returns", "functions"))])
table(["tool", "right number of arguments", "argument width", "argument kind and width", "returns a value or not", "return kind and width"], rows)

if TOTALS:
    print("Versions: `" + json.dumps(data["versions"]) + "`")
    sys.exit()
print("## Why a tested function did not match\n")
for t in TOOLS:
    why = collections.Counter()
    for f in functions:
        if not f["observable"] or matched(f, t):
            continue
        x = f["tools"][t]
        r = x.get("run")
        if not r:
            why["no body: " + str(x.get("reason"))] += 1
        elif r["compiled"]:
            why["runs, wrong result, crash or endless loop"] += 1
        else:
            why["uses an operation without a stated meaning" if x["unknown"] else "is not valid C: " + re.sub(r"\s*\[-W.*|; ISO.*", "", r["error"])] += 1
    print(f"{t}:\n")
    for k, n in why.most_common():
        print(f"- {n}: {k}")
    print()

for f in functions:
    for t in TOOLS:
        f["tools"][t].pop("text", None)
Path(sys.argv[2]).write_text("{\"versions\": " + json.dumps(data["versions"]) + ",\n\"programs\": " + json.dumps(programs) + ",\n\"functions\": [\n"
                             + ",\n".join(json.dumps(f) for f in functions) + "\n]}\n")
