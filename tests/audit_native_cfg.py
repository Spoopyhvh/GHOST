"""Check CFG structure against LLVM and SSA against backwards last-write searches."""
from collections import Counter, defaultdict
from copy import deepcopy
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
SOURCES = ("joins.S", "native_widths.S", "audit_native_flags.S")
EXIT = "exit"


def run(*args):
    return subprocess.check_output(args, text=True, timeout=20)


def llvm_graph(rows):
    """Only local direct branches and ordinary returns occur in these fixtures."""
    entry = rows[0][0]
    leaders = {entry}
    transfers = {}
    after = {a[0]: b[0] for a, b in zip(rows, rows[1:])}
    for pc, mnemonic, operands in rows:
        if mnemonic in ("retq", "ret"):
            transfers[pc] = {EXIT}
        elif mnemonic in ("b", "jmp") or mnemonic.startswith(("b.", "cb", "j")):
            dest = re.search(r"0x([\da-f]+)\s*<", operands)
            assert dest, (pc, mnemonic, operands)
            target = hex(int(dest[1], 16))
            assert target in {line[0] for line in rows}
            transfers[pc] = {target}
            leaders.add(target)
            if mnemonic not in ("b", "jmp"):
                transfers[pc].add(after[pc])
        else:
            continue
        if pc in after:
            leaders.add(after[pc])
    graph = {addr: set() for addr in leaders | {EXIT}}
    owner = entry
    for pc, _, _ in rows:
        if pc in leaders:
            owner = pc
        if pc in transfers:
            graph[owner].update(transfers[pc])
        elif after.get(pc) in leaders:
            graph[owner].add(after[pc])
    return graph


def reachable(graph, root, removed=None):
    seen, work = set(), [root]
    while work:
        node = work.pop()
        if node in seen or node == removed:
            continue
        seen.add(node)
        work.extend(graph[node])
    return seen


def dominance_parents(graph, root):
    # Removing d disconnects every node dominated by d. This uses neither
    # iterative dominator sets nor the implementation's tree algorithm.
    nodes = reachable(graph, root)
    cut = {d: nodes - reachable(graph, root, removed=d) for d in nodes}
    parents = {root: None}
    for v in nodes - {root}:
        strict = {d for d in nodes - {v} if v in cut[d]}
        nearest, = [d for d in strict if not (strict & cut[d] - {d})]
        parents[v] = nearest
    return parents


def check_trees(fn, graph):
    root = fn["address"]
    pred = {v: set() for v in graph}
    for v, targets in graph.items():
        for target in targets:
            pred[target].add(v)
    expected_edges = {(v, t) for v in graph for t in graph[v] if t != EXIT}
    assert expected_edges == {(e["from"], e["to"]) for e in fn["cfg"]["edges"]}
    assert set(graph) - {EXIT} == {n["address"] for n in fn["cfg"]["nodes"]}
    dom = dominance_parents(graph, root)
    post = dominance_parents(pred, EXIT)
    assert set(dom) <= set(post), "Fixture contains reachable code without a path to a return"
    assert set(dom) - {EXIT} == set(fn["cfg"]["reachable"])
    tree = {v["address"]: v for v in fn["semantic"]["dominators"]}
    for v in set(graph) - {EXIT}:
        assert tree[v]["reachable"] == (v in dom)
        assert tree[v]["idom"] == dom.get(v), (fn["name"], v, "idom")
        if v in dom:
            assert tree[v]["ipostdom"] == post[v], (fn["name"], v, "ipostdom")
    return pred, set(dom) - {EXIT}


def check_ssa(fn, graph, pred, active):
    model = fn["semantic"]
    blocks = defaultdict(list)
    for op in model["ir"]:
        if op["reachable"]:
            blocks[op["block"]].append(op)
    root = fn["address"]
    plain, phis, inputs = {}, {}, {}
    names = set()
    wanted_links = Counter()
    checked = Counter()
    for d in model["ssa"]:
        reg, address = d["register"], d["address"]
        assert d["id"] not in names
        names.add(d["id"])
        if d["op"] == "input":
            assert address == root
            inputs[reg] = d["id"]
        elif d["op"] == "phi":
            phis[address, reg] = d
        else:
            assert (address, reg) not in plain
            plain[address, reg] = d

    def last(block, stop, reg):
        # Search each path backwards until its first write, phi, or entry.
        found, seen, work = set(), set(), [(block, stop)]
        while work:
            node, before = work.pop()
            if (node, before) in seen:
                continue
            seen.add((node, before))
            ops = blocks[node] if before is None else blocks[node][:before]
            writer = next((op for op in reversed(ops) if reg in op["writes"]), None)
            if writer:
                found.add(plain[writer["address"], reg]["id"])
            elif (node, reg) in phis:
                found.add(phis[node, reg]["id"])
            else:
                if node == root:
                    found.add(inputs[reg])
                work.extend((p, None) for p in pred[node] & active)
        assert len(found) == 1, (fn["name"], block, reg, found)
        return found.pop()

    def links(address, user, args):
        wanted_links.update((address, user, a) for a in args if not a.startswith("#"))

    assert set(inputs) == set(model["inputs"])
    assert set(plain) == {(op["address"], reg) for ops in blocks.values()
                          for op in ops for reg in op["writes"]}
    for (b, reg), d in phis.items():
        incoming = set(pred[b]) & active
        if b == root:
            incoming.add("entry")
        labels = d["predecessors"]
        assert len(set(labels)) == len(labels) == len(d["operands"])
        assert set(labels) == incoming
        expected = [inputs[reg] if p == "entry" else last(p, None, reg) for p in labels]
        assert d["operands"] == expected, (fn["name"], b, reg, "phi operands")
        checked["phiInputs"] += len(expected)
        links(b, d["id"], expected)
    for b, ops in blocks.items():
        for i, op in enumerate(ops):
            a = op["address"]
            args = [r if r.startswith("#") else last(b, i, r) for r in op["operands"]]
            for k, reg in enumerate(op["writes"]):
                d = plain[a, reg]
                if "writeEffects" in op:
                    effect = op["writeEffects"][k]
                    assert effect["destination"] == reg and effect["op"] == d["op"]
                    assert d["operationBits"] == effect["valueBits"]
                    expected = [a if a.startswith("#") else last(b, i, a)
                                for a in effect["operands"]]
                else:
                    expected = [args[k]] if op["op"] == "compare" else args
                assert d["operands"] == expected, (fn["name"], a, reg, "reaching write")
                links(a, d["id"], expected)
            if op["op"] in ("branch", "return"):
                links(a, op["op"], args)
    assert wanted_links == Counter((r["address"], r["user"], r["definition"])
                                   for r in model["references"])
    checked["defUseLinks"] = sum(wanted_links.values())

    def read_before_write(node, reg):
        seen, work = set(), [node]
        while work:
            node = work.pop()
            if node in seen or node == EXIT:
                continue
            seen.add(node)
            for op in blocks[node]:
                if reg in op["operands"]:
                    return True
                if reg in op["writes"]:
                    break
            else:
                work.extend(graph[node])
        return False

    regs = {d["register"] for d in model["ssa"]}
    lives = {l["address"]: l for l in model["liveness"]}
    assert set(lives) == active
    for b in active:
        expected_in = {r for r in regs if read_before_write(b, r)}
        expected_out = {r for r in regs if any(read_before_write(t, r) for t in graph[b])}
        assert set(lives[b]["in"]) == expected_in, (b, "live-in")
        assert set(lives[b]["out"]) == expected_out, (b, "live-out")
    checked["livenessPairs"] = 2 * len(active)
    return checked


def reject(corrupted, check):
    try:
        check(corrupted)
    except AssertionError:
        return
    raise AssertionError("Independent check accepted a known incorrect report")


def audit():
    counts = Counter()
    with tempfile.TemporaryDirectory() as temp:
        obj = Path(temp) / "fixture.o"
        for arch in ("arm64", "x86_64"):
            for source in SOURCES:
                run("clang", "-arch", arch, "-c", ROOT / "fixtures" / source, "-o", obj)
                assembly = run("xcrun", "llvm-objdump", "-d", "--no-show-raw-insn", obj)
                ins = [(hex(int(a, 16)), m, ops) for a, m, ops in
                       re.findall(r"^\s*([\da-f]+):[ \t]+([\w.]+)([^\n]*)", assembly, re.M)]
                starts = {name: int(address, 16) for address, name in
                          re.findall(r"^([\da-f]+) T (\S+)$", run("xcrun", "llvm-nm", "-ng", obj), re.M)}
                image = json.loads(run(CLI, obj))
                assert set(starts) == {fn["name"] for fn in image["functions"]}
                for fn in image["functions"]:
                    start = starts[fn["name"]]
                    assert hex(start) == fn["address"]
                    end = min((v for v in starts.values() if v > start), default=float("inf"))
                    rows = [i for i in ins if start <= int(i[0], 16) < end]
                    graph = llvm_graph(rows)
                    pred, active = check_trees(fn, graph)
                    counts["functions"] += 1
                    counts["dominatorPairs"] += 2 * len(active)
                    counts["localEdges"] += sum(len(s - {EXIT}) for s in graph.values())
                    if fn["semantic"]["status"] != "modeled":
                        counts["ssaUnavailable"] += 1
                        continue
                    counts["modeledFunctions"] += 1
                    counts.update(check_ssa(fn, graph, pred, active))
                    if arch == "arm64" and fn["name"] == "_countsum":
                        damaged = deepcopy(fn)
                        phi = next(d for d in damaged["semantic"]["ssa"] if d["op"] == "phi"
                                   and len(set(d["operands"])) == 2)
                        phi["operands"].reverse()
                        reject(damaged, lambda v: check_ssa(v, graph, pred, active))
                        damaged = deepcopy(fn)
                        damaged["semantic"]["dominators"][1]["idom"] = None
                        reject(damaged, lambda v: check_trees(v, graph))
                        counts["detectedControlMutations"] += 2
    assert counts["detectedControlMutations"] == 2 and counts["phiInputs"] > 0
    return counts


if __name__ == "__main__":
    print(json.dumps(audit(), indent=2))
