"""Compare two complete builds on identical local fixtures and isolated stores."""

import argparse
import json
import os
import pathlib
import statistics
import subprocess
import tempfile
import time


def checked(command, **kwargs):
    start = time.perf_counter()
    run = subprocess.run(command, check=True, capture_output=True, timeout=30, **kwargs)
    return run.stdout, (time.perf_counter() - start) * 1000


def sample(values):
    return {
        "median_ms": round(statistics.median(values), 3),
        "min_ms": round(min(values), 3),
        "max_ms": round(max(values), 3),
        "count": len(values),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before_root", type=pathlib.Path)
    parser.add_argument("after_root", type=pathlib.Path)
    args = parser.parse_args()
    roots = [p.resolve() for p in (args.before_root, args.after_root)]
    fixture = pathlib.Path("fixtures/branches-arm64").resolve()
    with tempfile.TemporaryDirectory(prefix="ghost-perf-compare-") as tmp:
        sandbox = pathlib.Path(tmp)
        clocks = [dict(), dict()]
        exact_matches = {}
        for label, size, count in [
            ("cold_mach_o", None, 20),
            ("arm64_8192", 8192, 5),
            ("arm64_32768", 32768, 5),
        ]:
            for clock in clocks:
                clock[label] = []
            command_args = [fixture]
            if size is not None:
                raw = sandbox / f"{size}.bin"
                raw.write_bytes(bytes.fromhex("1f2003d5") * size)
                command_args = [raw, "arm64"]
            payloads = {}
            for i in range(count + 1):
                for index in [i % 2, 1 - (i % 2)]:
                    out, elapsed = checked(
                        [roots[index] / "dist/GhostCLI", *command_args]
                    )
                    if i == 0:
                        payloads[index] = out
                    else:
                        assert payloads[index] == out, (label, index, i)
                        clocks[index][label].append(elapsed)
            assert json.loads(payloads[0]) == json.loads(payloads[1]), label
            exact_matches[label] = payloads[0] == payloads[1]

        stores = [sandbox / "before", sandbox / "after"]
        for clock in clocks:
            clock["repeat_save_8192"] = []
        for i in range(13):
            for index in [i % 2, 1 - (i % 2)]:
                root = roots[index]
                _, elapsed = checked(
                    [
                        "node",
                        root / "server/admin.mjs",
                        "save",
                        sandbox / "8192.bin",
                        "arm64",
                    ],
                    env=dict(os.environ, GHOST_STORE=str(stores[index])),
                )
                if i == 0:
                    clocks[index]["first_save_8192"] = [elapsed]
                else:
                    clocks[index]["repeat_save_8192"].append(elapsed)

        print(json.dumps({
            "before": {label: sample(times) for label, times in clocks[0].items()},
            "after": {label: sample(times) for label, times in clocks[1].items()},
            "baseline_bytes_identical": exact_matches,
        }, indent=2))


if __name__ == "__main__":
    main()
