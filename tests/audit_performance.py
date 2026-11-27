"""Interleave baseline and candidate using fresh processes and temporary stores."""
import argparse
import json
import math
import os
from pathlib import Path
import statistics
import subprocess
import tempfile
import time


def summary(values):
    median = statistics.median(values)
    return {"n": len(values), "median": round(median, 3),
            "mad": round(statistics.median(abs(v - median) for v in values), 3),
            "p95_nearest_rank": round(sorted(values)[math.ceil(.95 * len(values)) - 1], 3)}


def measure(args, env, folder):
    # wait4 supplies peak resident bytes on Darwin, for the direct child.
    with tempfile.TemporaryFile(dir=folder) as out, tempfile.TemporaryFile(dir=folder) as err:
        start = time.perf_counter_ns()
        with subprocess.Popen(args, stdout=out, stderr=err, env=env) as child:
            _, status, usage = os.wait4(child.pid, 0)
            child.returncode = os.waitstatus_to_exitcode(status)
            elapsed = (time.perf_counter_ns() - start) / 1e6
            if child.returncode:
                err.seek(0)
                raise RuntimeError(err.read(2000).decode(errors="replace"))
        return elapsed, usage.ru_maxrss / 1048576


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path)
    options = parser.parse_args()
    builds = [options.baseline.resolve(), options.candidate.resolve()]
    results = {}
    with tempfile.TemporaryDirectory(prefix="ghost-benchmark-") as directory:
        tmp = Path(directory)
        inputs = []
        for size in [4, 64, 256]:
            source, obj = tmp / f"math{size}.c", tmp / f"math{size}.o"
            source.write_text("".join(
                f"unsigned sample_{i}(unsigned x, unsigned y) {{ return (x + {i}u) ^ (y * {i+3}u); }}\n"
                for i in range(size)))
            subprocess.run(["/usr/bin/clang", "-arch", "arm64", "-O1", "-c", source, "-o", obj], check=True)
            inputs.append(obj)
        envs = [dict(os.environ, GHOST_STORE=str(tmp / f"registry{i}")) for i in range(2)]
        jobs = {}
        for i, build in enumerate(builds):
            programs = build / "dist"
            for obj in inputs:
                cmd = [programs / "GhostCLI", obj]
                report = json.loads(subprocess.check_output(cmd, env=envs[i]))
                cases = int(obj.stem[4:])
                assert len(report["functions"]) == cases
                jobs.setdefault(f"native_{cases}_functions", []).append(cmd)
            for name, args in {
                "lua_source": [programs / "GhostLua", builds[0] / "fixtures/lua-source.lua"],
                "z3_memory": [programs / "GhostProof", "compare-memory", builds[0] / "fixtures/proof/memory-disjoint.json"],
                "repeat_private_save_64": [programs / "ghost-project", "save", inputs[1]],
                "library_query": [programs / "ghost-project", "library"],
            }.items():
                jobs.setdefault(name, []).append(args)
            subprocess.run(jobs["repeat_private_save_64"][i], env=envs[i], check=True, stdout=subprocess.DEVNULL)
        for name, pair in jobs.items():
            samples = [[], []]
            for trial in range(12):
                for i in [trial % 2, 1 - trial % 2]:
                    value = measure(pair[i], envs[i], directory)
                    if trial:
                        samples[i].append(value)
            results[name] = {label: {"wall_ms": summary([v[0] for v in s]),
                                     "child_peak_mib": summary([v[1] for v in s])}
                             for label, s in zip(["baseline", "candidate"], samples)}
    print(json.dumps({"method": "alternating complete fresh process, one warm-up then 11 measured trials per build, OS page cache uncontrolled", "results": results}, indent=2))


if __name__ == "__main__":
    main()
