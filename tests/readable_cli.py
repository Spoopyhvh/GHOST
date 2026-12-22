#!/usr/bin/env python3
"""GhostCLI, with the readable lines in place of the original best-effort lines.

Tests that run best-effort output against machine code take the engine from
GHOST_TEST_CLI. With this file there, they check the readable text instead.
"""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys

CLI = os.environ.get("GHOST_READABLE_CLI", Path(__file__).resolve().parents[1] / "dist/GhostCLI")


def shorten(common, function, workers=None):
    out = subprocess.run([*common, "--readable", function["address"]], capture_output=True, timeout=100)
    assert out.returncode == 0, out
    body = json.loads(out.stdout)["bestEffort"]
    view = body.pop("readable")
    assert body == function["semantic"]["bestEffort"], function["name"]
    assert view["status"] == "available", (function["name"], view)
    return view


def main():
    args = sys.argv[1:]
    done = subprocess.run([str(CLI), *args], capture_output=True)
    if done.returncode or not args or args[-1] != "--best-effort":
        sys.stdout.buffer.write(done.stdout)
        sys.stderr.buffer.write(done.stderr)
        return done.returncode
    report = json.loads(done.stdout)
    common = [str(CLI), *args[:-1], *["auto", "0", "32768"][len(args) - 2:]]

    def one(function):
        body = function["semantic"].get("bestEffort", {})
        if body.get("status") == "available":
            rows = body["lines"]
            body["lines"] = [{**rows[l["from"][0]], **{k: l[k] for k in ("text", "confidence")}}
                             for l in shorten(common, function)["lines"]]

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(one, report["functions"]))
    print(json.dumps(report))
    return 0


if __name__ == "__main__":
    sys.exit(main())
