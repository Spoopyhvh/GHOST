"""Shrink deterministic uint64 input mismatches and preserve the controlled C reproducer."""
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import tempfile


def minimize(inputs, observe, budget=128):
    current = list(inputs)
    trials = 0
    for bit in reversed(range(64)):
        for index in range(len(current)):
            if trials == budget:
                return current, trials
            if not current[index] & (1 << bit):
                continue
            candidate = current.copy()
            candidate[index] &= ~(1 << bit)
            trials += 1
            if observe(candidate):
                current = candidate
    return current, trials


def preserve(row, original_source, harness, obj, cli, compiler, oracle):
    folder = Path(os.environ.get("GHOST_SEMANTIC_FAILURES",
                                 Path(__file__).resolve().parents[1] / "build/titan/failures"))
    folder.mkdir(parents=True, exist_ok=True)
    executable = harness.parent / "check"
    def replay(inputs):
        try:
            result = subprocess.run([executable], input="%x %x\n" % tuple(inputs),
                                    capture_output=True, text=True, timeout=1)
            actual = [int(v, 16) for v in result.stdout.split()]
        except (ValueError, subprocess.TimeoutExpired):
            return None
        expected = oracle(row["name"], *inputs)
        if result.returncode or not actual:
            return None
        if row["classification"] == "incorrect":
            matches = len(actual) == 2 and actual[0] == expected and actual[1] != expected
        else:
            matches = actual[0] != expected
        return {"expected": expected, "actual": actual} if matches else None

    reduced, trials = minimize(row["inputs"], replay)
    observed = replay(reduced)
    record = {"function": row["name"], "classification": row["classification"],
              "architecture": row["architecture"], "optimization": row["optimization"],
              "inputs": row["inputs"], "minimizedInputs": reduced if observed else None,
              "originalObservation": {k: row[k] for k in ("expected", "original", "reconstructed", "actual") if k in row},
              "replay": observed, "trials": trials,
              "compiler": subprocess.check_output([compiler, "--version"], text=True).splitlines()[0],
              "compileOriginal": ["-arch", row["architecture"], "-" + row["optimization"],
                                  "-fno-stack-protector", "-ffp-contract=off"],
              "compileHarness": ["-arch", row["architecture"], "-O1", "-fsanitize=undefined",
                                 "-fsanitize-trap=undefined"],
              "cliSHA256": sha256(cli.read_bytes()).hexdigest(),
              "instructionSHA256": row["instructionSHA256"]}
    with tempfile.TemporaryDirectory(dir=folder) as staging:
        stage = Path(staging) / "record"
        stage.mkdir()
        for source, filename in [(original_source, "original.c"), (harness, "replay.c"), (obj, "original.o")]:
            data = source.read_bytes()
            record[filename] = sha256(data).hexdigest()
            (stage / filename).write_bytes(data)
        payload = json.dumps(record, indent=2, sort_keys=True) + "\n"
        (stage / "failure.json").write_text(payload)
        dest = folder / sha256(payload.encode()).hexdigest()
        try:
            stage.rename(dest)
        except OSError:
            if not (dest / "failure.json").is_file() or (dest / "failure.json").read_text() != payload:
                raise
    return str(dest)
