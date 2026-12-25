"""One totals-only evaluation of the readable view. See docs/COORDINATION.md.

Pass stripped program paths from ghidra_compare.compare.build. The destination
must be new. Keep code, diagnostics and addresses out of the results.
"""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import sys
import tempfile

import readable
import readable_execution as execution
from readable_cli import CLI, shorten


def prepare(common, f):
    rows = f["semantic"]["bestEffort"]["lines"]
    try:
        # shorten also checks that the original body is unchanged.
        view = shorten(common, f)
    except Exception:
        return Counter(view_errors=1), None
    counts = Counter(views=1, before=len(rows), after=len(view["lines"]),
                     jumps_before=sum("goto " in r["text"] for r in rows),
                     jumps_after=sum("goto " in r["text"] for r in view["lines"]))
    try:
        readable.check({"lines": rows, "readable": view})
    except Exception:
        counts["evidence_errors"] += 1
    try:
        original = [{"text": r["text"], "from": [n]} for n, r in enumerate(rows)]
        saves = {h["line"] for h in view["hidden"] if h["reason"].endswith(
            ("for the caller.", "back to the caller."))}
        a = execution.statements(original, rows, True, (), saves)
        b = execution.statements(view["lines"], rows, False, view["names"])
        statements = sum(n not in saves and r["ir"] not in ("variable", "label", "unreached")
                         and not r["text"].strip().startswith("}") for n, r in enumerate(rows))
        return counts, (a, b, len(rows), statements)
    except Exception:
        counts["translation_errors"] += 1
        return counts, None


def execute(folder, batch):
    # Same comparison and limits as readable_execution.compare. Split a
    # failed compilation before running anything so one unsupported body
    # cannot exclude its neighbours. Never rerun an executed body.
    if not batch:
        return Counter()
    source = [f"#define ROUNDS {execution.ROUNDS}\n#define EVENTS 20000", execution.PRELUDE]
    calls = ["int main() { setbuf(stdout, nullptr);"]
    for i, (a, b, size, _) in enumerate(batch):
        source += [f"static u64 a{i}() {{ {a}\n}}", f"static u64 b{i}() {{ {b}\n}}",
                   f"static uint8_t h{i}[{size}];"]
        calls.append(f'check("{i}", a{i}, b{i}, h{i}, {size});')
    with tempfile.TemporaryDirectory(dir=folder) as work:
        cpp, exe = Path(work) / "check.cpp", Path(work) / "check"
        cpp.write_text("\n".join(source + calls + ["}"]))
        try:
            made = execution.run("clang++", "-std=c++20", "-O0", "-fwrapv", "-w", cpp, "-o", exe)
        except subprocess.TimeoutExpired:
            return Counter(compile_timeouts=len(batch))
        if made.returncode:
            if len(batch) == 1:
                return Counter(compile_errors=1)
            half = len(batch) // 2
            return execute(folder, batch[:half]) + execute(folder, batch[half:])
        try:
            result = execution.run(exe, timeout=300)
        except subprocess.TimeoutExpired:
            return Counter(execution_timeouts=len(batch))
        totals = Counter()
        for i, line in enumerate(result.stdout.splitlines()):
            fields = line.split()
            if fields[:2] == ["ok", str(i)]:
                totals.update(matched=1, runs=execution.ROUNDS, ended=int(fields[2]),
                              reached=int(fields[3]), statements=batch[i][3])
            elif fields[:2] == ["MISMATCH", str(i)]:
                totals.update(mismatches=1, runs=int(fields[3]))
            else:
                break
        totals["execution_errors"] = len(batch) - totals["matched"] - totals["mismatches"]
        if result.returncode:
            totals["process_errors"] += 1
        return totals


def measure(path):
    common = [str(CLI), str(path), "auto", "0", "65536"]
    result = execution.run(*common, "--best-effort")
    if result.returncode:
        return Counter(report_errors=1)
    report = json.loads(result.stdout)
    work = [f for f in report["functions"] if f["semantic"].get("bestEffort", {}).get("status") == "available"]
    counts = Counter(listed=len(report["functions"]), eligible=len(work),
                     truncated=int(report["info"]["instructionLimitReached"]))
    batches = [[] for _ in range(8)]
    with ThreadPoolExecutor(6) as pool, tempfile.TemporaryDirectory() as tmp:
        for i, (totals, case) in enumerate(pool.map(lambda f: prepare(common, f), work)):
            counts.update(totals)
            if case:
                batches[i % len(batches)].append(case)
        for totals in pool.map(lambda batch: execute(tmp, batch), batches):
            counts.update(totals)
    return counts


def main():
    out, *paths = map(Path, sys.argv[1:])
    assert __debug__ and paths and all(p.is_file() for p in paths)
    assert len({p.resolve() for p in paths}) == len(paths)
    def safe(path):
        try:
            return measure(path)
        except Exception:
            return Counter(harness_errors=1)
    failed = False
    with out.open("x") as stream, ThreadPoolExecutor(2) as pool:
        for path, counts in zip(paths, pool.map(safe, paths)):
            failed |= any(v for k, v in counts.items() if k.endswith(("_errors", "_timeouts")) or k == "mismatches")
            print(json.dumps(dict(build=path.parent.name, **counts)), file=stream, flush=True)
            print(path.parent.name, "measured", flush=True)
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
