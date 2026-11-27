"""Validate the retained independent run records and summarize their measured scope."""
import argparse
import hashlib
import json
from pathlib import Path


def summarize(folder):
    result = {}

    def read(name):
        return json.loads((folder / (name + ".json")).read_text())

    for name, field, outcome in [
        ("proof-heldout", "results", "pass"), ("proof-stdio", "results", "pass"),
        ("input", "checks", "pass"), ("storage", "results", "pass"),
        ("guest-audit", "checks", "passed"), ("language-integrity", "checks", "pass"),
    ]:
        rows = read(name)[field]
        if not rows or any(row[outcome] is not True for row in rows):
            raise ValueError("Unsuccessful retained checks in " + name)
        result[name] = len(rows)

    scope = read("native-flow")
    result["nativeHeldout"] = {
        "functionBuilds": len(scope),
        "comparedBuilds": sum(row["comparedInputs"] > 0 for row in scope),
        "matchedInputs": sum(row["comparedInputs"] for row in scope),
        "partialBuilds": sum(row["status"] == "partial" for row in scope),
    }
    result["independentCFG"] = read("native-cfg")
    matrix = read("tool-coverage")
    if any(not row["rejectedInvalid"] or not row["httpDelivery"] or not row["stdioDelivery"]
           for row in matrix["rows"]):
        raise ValueError("Incomplete per-tool delivery matrix")
    result["mcp"] = {"read": sum(row["readOnly"] for row in matrix["rows"]),
                     "optInWrite": sum(not row["readOnly"] for row in matrix["rows"]),
                     "privateProjectAssertions": matrix["privateProjectChecks"]}
    result["guestImageComparisons"] = read("guest")["comparisonCount"]
    corpus = read("corpus-final")
    result["corpus"] = {k: corpus[k] for k in ("seed", "inputs", "executions")}
    lua = read("lua-values")
    if lua["valueFailures"] or lua["unguardedRewrites"] or any(row["actual"] != row["reference"] for row in lua["signedResults"]):
        raise ValueError("Lua reference behavior differs from the candidate result")
    result["lua"] = {"runtimes": lua["referenceRuntimes"], "observations": lua["valueObservations"],
                     "signedZeroComparisons": len(lua["signedResults"])}
    restore = read("storage-restore")
    if not restore["pass"] or not restore["originalIntact"]:
        raise ValueError("Registry backup verification failed")
    result["migration"] = restore
    if read("lldb-authorized")["status"] != "verified":
        raise ValueError("Missing owned-fixture debugger observation")
    result["liveChatGPT"] = "unverified"
    result["signing"] = "ad hoc"
    result["disposition"] = "Engineering Preview"
    evidence = ["candidate-build.log", "candidate-regression.log", "candidate-http.log",
                "packaged-desktop.log", "codex-packaged.log", "http-framing.log",
                "candidate-guard.log", "threads.log", "offline.json", "corpus-final.json",
                "guest-audit.json", "storage.json", "tool-coverage.json", "desktop/workflows.json"]
    result["recordSha256"] = {f: hashlib.sha256((folder / f).read_bytes()).hexdigest() for f in evidence}
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    print(json.dumps(summarize(parser.parse_args().directory), indent=2))
