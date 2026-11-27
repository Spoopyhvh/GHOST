"""Bounded grammar-blind sampling of copied, project-owned parser fixtures."""
import hashlib
import json
import os
from pathlib import Path
import random
import subprocess
import tempfile
import time

from pe_fixture import synthetic_pe

root = Path(__file__).resolve().parents[1]
cli = Path(os.environ.get("GHOST_TEST_CLI", root / "dist/GhostCLI")).resolve()
rng = random.Random(810031)
language = root / "dist/GhostCLI"
sources = [
    ("mach-o", "auto", "fixtures/branches-arm64"),
    ("fat", "auto", "fixtures/branches-fat"),
    ("lua", "lua", "fixtures/lua-bytecode/lua-5.3.6-capture-cells.luac"),
    ("luajit", "lua", "fixtures/lua-bytecode/luajit-2.1-open-tuples.luac"),
    ("python", "python", "fixtures/python/scope311.pyc"),
    ("java", "jvm", "fixtures/jvm/scope17.class"),
    ("javascript", "javascript", "fixtures/javascript.js"),
]

def run_corpus(directory):
    generated = []
    for label, triple, mode, source in [
        ("elf", "x86_64-linux-gnu", "auto", "audit_native.c"),
        ("wasm", "wasm32", "wasm", "wasm_lab.c"),
    ]:
        obj = directory / (label + ".o")
        subprocess.run(["/usr/bin/clang", "--target=" + triple, "-O1", "-c",
                        root / "fixtures" / source, "-o", obj], check=True, timeout=20)
        generated.append((label, mode, obj))
    for label, mode, contents in [
        ("pe32", "auto", synthetic_pe(False)), ("pe32-plus", "auto", synthetic_pe(True)),
        ("raw-arm64", "arm64", bytes.fromhex("20008052c0035fd6")),
    ]:
        binary = directory / label
        binary.write_bytes(contents)
        generated.append((label, mode, binary))
    results = []
    for label, mode, name in [*sources, *generated]:
        path = root / name
        original = path.read_bytes()
        sha = hashlib.sha256(original).hexdigest()
        counts = {}
        start = time.perf_counter()
        for trial in range(41):
            sample = bytearray(original)
            if 0 < trial <= 16:
                sample = sample[:rng.randrange(len(sample))]
            elif trial > 16:
                for _ in range(1 + trial % 5):
                    sample[rng.randrange(len(sample))] ^= 1 << rng.randrange(8)
            runner = cli if mode in ("auto", "arm64") else language
            job = subprocess.run([runner, "-", mode], input=sample, timeout=6, capture_output=True)
            assert job.returncode in (0, 1), (label, trial, job.returncode, job.stderr[:200])
            assert not any(word in job.stderr for word in [b"Sanitizer:", b"runtime error:"]), (label, trial)
            obj = json.loads(job.stdout)
            if trial == 0:
                assert job.returncode == 0, (label, "unmodified control failed", obj.get("error"))
            assert (job.returncode == 1) == ("error" in obj), (label, trial, obj.keys())
            outcome = "rejected" if job.returncode else (obj.get("lua") or obj.get("language") or {}).get("info", {}).get("status", "report")
            counts[outcome] = counts.get(outcome, 0) + 1
        assert hashlib.sha256(path.read_bytes()).hexdigest() == sha
        results.append({"parser": label, "seed_sha256": sha, "runs": 41, "outcomes": counts,
                        "elapsed_seconds": round(time.perf_counter()-start, 3)})
    return results


with tempfile.TemporaryDirectory(prefix="ghost-corpus-") as tmp:
    results = run_corpus(Path(tmp))
print(json.dumps({"seed": 810031, "campaign": "fixed-budget seeded mutation and truncation",
                  "inputs": len(results), "executions": sum(r["runs"] for r in results), "results": results}, indent=2))
