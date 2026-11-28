"""Inventory the native C holdout's production IR. Run ascension_holdout_c for correctness."""
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import tempfile

from ascension_holdout_c import CLANG, CLI, NAMES, SOURCE


def inventory(report, arch, opt, counts, bodies):
    functions = {fn["name"]: fn for fn in report["functions"]}
    rows = []
    for name in NAMES:
        fn = functions.get("_" + name)
        row = {"name": name, "architecture": arch, "optimization": opt}
        rows.append(row)
        if fn is None:
            row["status"] = "missing"
            counts["missingSymbols"] += 1
            continue
        semantic = fn["semantic"]
        row.update(status=semantic["status"], instructionSHA256=fn["sha256"])
        counts[semantic["status"] + "Variants"] += 1
        reachable = [ins for ins in semantic["ir"] if ins["reachable"]]
        opaque = [ins for ins in reachable if ins["op"] == "opaque"]
        row["reachableIRRows"] = len(reachable)
        row["opaqueReachableIRRows"] = len(opaque)
        counts["reachableIRRows"] += len(reachable)
        counts["opaqueReachableIRRows"] += len(opaque)
        row["diagnostics"] = semantic["diagnostics"]
        row["opaqueMnemonics"] = dict(sorted(Counter(ins["decoded"] for ins in opaque).items()))
        for mnemonic in row["opaqueMnemonics"]:
            bodies[(arch, mnemonic)].add(fn["sha256"])
    return rows


def main():
    counts = Counter()
    bodies = defaultdict(set)
    rows = []
    with tempfile.TemporaryDirectory(prefix="ghost-holdout-inventory-") as temp:
        obj = Path(temp) / "fixture.o"
        for arch in ("arm64", "x86_64"):
            for opt in ("O0", "O1", "O2"):
                subprocess.run([CLANG, "-arch", arch, "-" + opt, "-fno-stack-protector",
                                "-ffp-contract=off", "-c", SOURCE, "-o", obj], check=True, timeout=30)
                report = json.loads(subprocess.check_output([CLI, obj], timeout=30))
                rows.extend(inventory(report, arch, opt, counts, bodies))
    ranking = [{"architecture": arch, "mnemonic": mnemonic, "distinctBodies": len(hashes)}
               for (arch, mnemonic), hashes in bodies.items()]
    ranking.sort(key=lambda item: (-item["distinctBodies"], item["architecture"], item["mnemonic"]))
    print(json.dumps({"sourceSHA256": sha256(SOURCE.read_bytes()).hexdigest(),
                      "cliSHA256": sha256(CLI.read_bytes()).hexdigest(),
                      "compiler": subprocess.check_output([CLANG, "--version"], text=True).splitlines()[0],
                      "counts": counts, "opaqueMnemonicsByDistinctBody": ranking, "variants": rows}, indent=2))


if __name__ == "__main__":
    main()
