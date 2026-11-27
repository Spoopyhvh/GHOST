"""Gate the Ascension archive on measured native, proof and transport results."""
import argparse
import hashlib
import json
from pathlib import Path


def delivered(path):
    names = set()
    for line in path.read_text().splitlines():
        if line.startswith('{"time"'):
            row = json.loads(line)
            if row.get("status") == "ok":
                names.add("ghost_" + row["tool"])
    return names


def summarize(root):
    def record(name):
        return json.loads((root / name).read_text())

    r = {}
    for label, path in [("baseline", "baseline/native-flow.json"), ("candidate", "native-flow.json")]:
        rows = record(path)
        assert len(rows) == 30 and all(row["status"] in ("modeled", "partial") for row in rows)
        r[label] = {
            "nativeModeled": sum(row["status"] == "modeled" for row in rows),
            "nativePartial": sum(row["status"] == "partial" for row in rows),
            "oracleComparisons": sum(row["comparedInputs"] for row in rows),
        }

    proof = record("proof-critical.json")["results"]
    assert all(row["pass"] for row in proof)
    assert len(proof) >= 7
    r["soundnessRegressionChecks"] = len(proof)
    byte = record("packaged-byte-proof.json")
    assert byte["equivalent"] == "proven-equivalent" and byte["different"] == "proven-different"
    r["byteProofWitness"] = byte["counterexample"]

    acl = record("permissions/grants-final.json")
    assert acl["passed"] >= 7
    r["grantReviewChecks"] = acl["passed"]

    stdio = delivered(root / "test-final.log")
    http = delivered(root / "mcp-http.log")
    opt_in = (root / "mcp-http-writes.log").read_text()
    matrix = record("mcp-matrix.json")
    for row in matrix["rows"]:
        name = row["name"]
        assert row["rejectedInvalid"] and name in stdio, name
        if row["readOnly"]:
            assert name in http, name
    assert "PASS authenticated HTTP tested all five writes" in opt_in
    assert matrix["discovered"] == 93
    r["mcp"] = {
        "defaultRead": sum(row["readOnly"] for row in matrix["rows"]),
        "optInWrite": sum(not row["readOnly"] for row in matrix["rows"]),
        "privateProjectDenials": matrix["privateProjectChecks"],
    }
    for transport in ("stdio", "http"):
        context = record("permissions/context-packaged-" + transport + ".json")
        assert context["pass"]
        r["mcp"]["compoundChecks_" + transport] = len(context["checked"])

    assert record("backup-packaged.json")["status"] == "passed"
    desktop = record("desktop/final/verification.json")
    assert desktop["native"]["diagnosticAtLoad"] and desktop["reviewActionsVerified"]
    assert desktop["firstOpenPrivacy"]["access"] == "paused"
    assert desktop["backupIntegrity"] == "ok" and not desktop["foreignKeyViolations"]
    assert record("execution/lldb-final.json")["status"] == "verified"
    assert record("offline.json")["deniedSocketErrno"] == 1
    assert "identical outputs: true" in (root / "sanitizer-guard.log").read_text()
    assert "Ghost tools" in (root / "codex-packaged.log").read_text()
    assert "PASS portable native and Lua CLI" in (root / "packaged-headless.log").read_text()
    paths = [
        "baseline/build-test.log", "baseline/http.log", "build-release.log", "test-final.log",
        "native-heldout.json", "independent-native-c-final.json", "baseline/independent-native-c.json",
        "proof-critical.json", "packaged-byte-proof.json", "lua/lexical-exits.json",
        "scalar/after.json", "mcp-http.log", "mcp-http-writes.log", "mcp-matrix.json",
        "codex-packaged.log", "permissions/context-packaged-stdio.json",
        "permissions/context-packaged-http.json", "permissions/grants-final.json",
        "packaged-headless.log", "sanitizer-guard.log", "offline.json", "backup-packaged.json",
        "execution/leaf-final.json", "execution/lldb-final.json", "desktop/final/verification.json",
        "desktop/startup.json", "packaged-desktop.log", "sanitized-heldout.json",
        "paired-performance.json", "paired-mcp.json",
    ]
    r["recordSha256"] = {path: hashlib.sha256((root / path).read_bytes()).hexdigest()
                         for path in paths}
    r["liveChatGPT"] = "unverified"
    r["releaseStatus"] = "Engineering Preview"
    return r


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    print(json.dumps(summarize(parser.parse_args().evidence), indent=2))
