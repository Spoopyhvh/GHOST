"""Best-effort bodies on request: one function by address, or all of them.

A normal report must contain none, and a single body must equal the one in the
full export byte for byte.
"""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
SOURCE = """
#include <stdlib.h>
extern int ext(int, void *);
int plain(int a) { return a * 3; }
int calls(int a) { int x[4] = {a, 1, 2, 3}; return ext(a, x) + x[a & 3]; }
int table(int a) { switch (a) { case 0: return ext(1, 0); case 1: return 7; case 2: return ext(4, 0); case 3: return 9;
  case 4: return ext(5, 0); case 5: return 11; case 6: return ext(6, 0); default: abort(); } }
unsigned long divide(unsigned long a, unsigned long b, unsigned long *r) { *r = a % b; return a / b; }
double real(double a, double b) { return a * b + 1; }
"""


def run(*args):
    r = subprocess.run([str(a) for a in args], capture_output=True, text=True, timeout=100)
    return r.returncode, r.stdout, r.stderr


def compare(path, arch="auto", slice="0", budget="32768", workers=6):
    """Counts of functions whose requested body equals the exported one."""
    common = [CLI, path, arch, slice, budget]
    full, normal = (json.loads(run(*common, *extra)[1]) for extra in (["--best-effort"], []))
    exported = {f["address"]: f["semantic"].pop("bestEffort", None) for f in full["functions"]}
    assert '"bestEffort"' not in json.dumps(normal) and full == normal, path
    counts = {"modeled": 0, "same": 0, "capped": 0, "over limits": 0, "no code": 0, "cut off": 0}

    def one(f):
        code, out, _ = run(*common, "--function", f["address"])
        r = json.loads(out)
        if r["beyondReportBudget"]:  # the report's budget ended inside it
            assert f is full["functions"][-1] and full["info"]["instructionLimitReached"]
            return "cut off"
        assert code == 0 and (r["address"], r["end"], r["name"], r["status"]) == (
            f["address"], f["end"], f["name"], f["semantic"]["status"]), (path, f["name"])
        body, want = r["bestEffort"], exported[f["address"]]
        if want is None:
            assert f["semantic"]["status"] == "modeled" and body["status"] == "unavailable" and "fully modeled" in body["reason"]
            return "modeled"
        if "64 MiB" in want.get("reason", ""):
            assert body["status"] == "available" and body["lines"], f["name"]
            return "capped"
        assert json.dumps(body, sort_keys=True) == json.dumps(want, sort_keys=True), (path, f["name"])
        if body["status"] == "available":
            return "same"
        assert f["semantic"]["status"] == "budget" or "listedStart" in f, (f["name"], body)
        return "no code" if "listedStart" in f else "over limits"

    with ThreadPoolExecutor(workers) as pool:
        for kind in pool.map(one, full["functions"]):
            counts[kind] += 1
    return counts, full["info"]


def main():
    total = 0
    with tempfile.TemporaryDirectory(prefix="ghost-request-") as folder:
        tmp = Path(folder)
        (tmp / "f.c").write_text(SOURCE)
        for arch in ("arm64", "x86_64"):
            for level in ("-O0", "-O2"):
                for kind, flags in (("o", ["-c"]), ("dylib", ["-dynamiclib", "-undefined", "dynamic_lookup"])):
                    out = tmp / f"{arch}{level}.{kind}"
                    assert run("clang", "-arch", arch, level, *flags, tmp / "f.c", "-o", out)[0] == 0
                    counts, _ = compare(out)
                    assert counts["same"] >= 3 and not counts["capped"], (out.name, counts)
                    total += counts["same"]
        for slice in ("0", "1"):
            total += compare(ROOT / "fixtures/branches-fat", slice=slice)[0]["same"]
        path = tmp / "arm64-O2.dylib"
        inside = json.loads(run(CLI, path)[1])["instructions"][1]["address"]
        code, out, _ = run(CLI, path, "--function", inside)
        assert code == 1 and json.loads(out) == {"error": "No function starts at this address."}, out
        # A small report budget does not limit a request.
        last = json.loads(run(CLI, path, "--best-effort")[1])["functions"][-1]
        code, out, _ = run(CLI, path, "auto", "0", "4", "--function", last["address"])
        r = json.loads(out)
        assert code == 0 and r["beyondReportBudget"] and r["bestEffort"] == last["semantic"]["bestEffort"], out[:300]
        assert run(CLI, path, "auto", "0", "4", "--function", "0x7fffffff0000")[0] == 1
        for bad in ("4096", "0x", "0xzz", "0x10000000000000000", ""):
            assert run(CLI, path, "--function", bad)[0] == 2, bad
    print(f"PASS requested bodies equal the full export: {total} functions, and normal reports have none")


if __name__ == "__main__":
    if len(sys.argv) > 1:  # file [slice]: every function of a real program
        counts, info = compare(sys.argv[1], slice=sys.argv[2] if len(sys.argv) > 2 else "0", budget="65536", workers=9)
        print(sys.argv[1:], info["architecture"], counts, "instruction limit reached:", info["instructionLimitReached"])
    else:
        main()
