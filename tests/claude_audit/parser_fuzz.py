#!/usr/bin/env python3
"""GHOST 9.1 independent mutation fuzzer for the native and language parsers.

Runs GhostCLI (normally an ASan+UBSan build) on mutated seeds for a fixed
wall-clock duration using a seeded RNG. A finding is any sanitizer report,
signal, unexpected exit code, or a run exceeding the per-input deadline.
Minimized reproducers are written to --findings.

Usage: parser_fuzz.py --cli build/sanitized/GhostCLI --seconds 600 \
         --findings build/native-fuzz-findings [--seed N] [--jobs 8] [--languages]
Build the sanitized GhostCLI with scripts/sanitize.sh.
"""
import argparse
import glob
import hashlib
import json
import os
import random
import struct
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
INTERESTING32 = [0, 1, 0x7f, 0x80, 0xff, 0x100, 0x7fff, 0x8000, 0xffff, 0x10000,
                 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff]


def seeds(languages=False):
    out = []
    patterns = [("fixtures/branches-arm64", None), ("fixtures/branches-x64", None),
                ("fixtures/branches-fat", None), ("fixtures/joins-*.o", None)]
    # The language readers are JavaScript. tests/fuzz_readers.mjs fuzzes them in
    # process, where an internal fault is distinguishable from a rejection.
    if languages:
        patterns += [("fixtures/lua-bytecode/*.luac", "lua"), ("fixtures/jvm/*.class", "jvm"),
                     ("fixtures/python/*.pyc", "python"), ("fixtures/wasm/*.wasm", "wasm")]
    for pattern, mode in patterns:
        for path in sorted(glob.glob(str(ROOT / pattern))):
            out.append((Path(path).name, Path(path).read_bytes(), mode))
    # Generated ELF and PE seeds from the existing fixture writers, if present.
    work = Path(tempfile.mkdtemp(prefix="ghost-fuzz-seeds-"))
    for name, src, target in [("elf-x64.o", "int f(int a){return a*7+1;}\n", "x86_64-linux-gnu"),
                              ("elf-a64.o", "int f(int a){return a>3?a:3;}\n", "aarch64-linux-gnu"),
                              ("pe-x64.obj", "int f(int a){return a^5;}\n", "x86_64-pc-windows-msvc")]:
        c = work / "s.c"
        c.write_text(src)
        r = subprocess.run(["/usr/bin/clang", "-target", target, "-O1", "-c", str(c), "-o", str(work / name)],
                           capture_output=True)
        if r.returncode == 0:
            out.append((name, (work / name).read_bytes(), None))
    return out


def mutate(rng, data):
    b = bytearray(data)
    for _ in range(rng.randint(1, 6)):
        k = rng.random()
        if not b:
            break
        if k < 0.35:
            i = rng.randrange(len(b))
            b[i] ^= 1 << rng.randrange(8)
        elif k < 0.6:
            # header-biased 32-bit field overwrite with a boundary value
            limit = min(len(b) - 4, 4096) if rng.random() < 0.8 else len(b) - 4
            if limit > 0:
                i = rng.randrange(limit) & ~3 if rng.random() < 0.7 else rng.randrange(limit)
                struct.pack_into("<I", b, i, rng.choice(INTERESTING32))
        elif k < 0.72:
            i = rng.randrange(len(b))
            b[i] = rng.choice([0, 0x7f, 0x80, 0xff])
        elif k < 0.82:
            del b[rng.randrange(1, len(b) + 1):]
        elif k < 0.92:
            i, j = sorted(rng.randrange(len(b)) for _ in range(2))
            b[j:j] = b[i:j][:4096]
        else:
            i = rng.randrange(len(b))
            del b[i:i + rng.randint(1, 64)]
    return bytes(b)


def run(cli, data, mode, timeout):
    with tempfile.NamedTemporaryFile(delete=False) as f:
        f.write(data)
        path = f.name
    try:
        args = [cli, path] + ([mode] if mode else [])
        env = dict(os.environ, ASAN_OPTIONS="detect_leaks=0:abort_on_error=0:halt_on_error=1",
                   UBSAN_OPTIONS="halt_on_error=1:print_stacktrace=1")
        start = time.monotonic()
        try:
            r = subprocess.run(args, capture_output=True, timeout=timeout, env=env)
        except subprocess.TimeoutExpired:
            return "hang", "", time.monotonic() - start
        err = r.stderr.decode("latin1", "replace")
        if "AddressSanitizer" in err or "runtime error:" in err or "UndefinedBehaviorSanitizer" in err:
            return "sanitizer", err[-4000:], time.monotonic() - start
        if r.returncode < 0:
            return "signal%d" % -r.returncode, err[-2000:], time.monotonic() - start
        if r.returncode not in (0, 1):
            return "exit%d" % r.returncode, err[-2000:], time.monotonic() - start
        return "ok" if r.returncode == 0 else "rejected", "", time.monotonic() - start
    finally:
        os.unlink(path)


def minimize(cli, data, mode, kind, timeout):
    """Greedy chunk removal while the same finding class reproduces."""
    best = data
    chunk = max(1, len(best) // 2)
    while chunk >= 1:
        i, changed = 0, False
        while i < len(best):
            cand = best[:i] + best[i + chunk:]
            if cand and run(cli, cand, mode, timeout)[0] == kind:
                best, changed = cand, True
            else:
                i += chunk
        if not changed:
            chunk //= 2
    return best


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cli", default=str(ROOT / "build/sanitized/GhostCLI"))
    ap.add_argument("--languages", action="store_true",
                    help="also mutate language seeds through --lang-cli (process-level outcomes only)")
    ap.add_argument("--lang-cli", default=str(ROOT / "dist/GhostCLI"),
                    help="GhostCLI with sibling language launchers (JS parsers are not sanitized)")
    ap.add_argument("--seconds", type=int, default=300)
    ap.add_argument("--seed", type=lambda s: int(s, 0), default=0xF022)
    ap.add_argument("--jobs", type=int, default=8)
    ap.add_argument("--timeout", type=float, default=20.0)
    ap.add_argument("--findings", default=str(ROOT / "fixtures/claude_audit/fuzz"))
    ap.add_argument("--out")
    a = ap.parse_args()
    corpus = seeds(a.languages)
    rng = random.Random(a.seed)
    stats = {"seed": hex(a.seed), "cli": a.cli, "seeds": [n for n, _, _ in corpus], "executions": 0,
             "outcomes": {}, "perSeed": {}, "findings": [], "slowest": 0.0}
    deadline = time.monotonic() + a.seconds
    seen = set()
    started = time.monotonic()

    def one(job):
        name, data, mode = job
        return job, run(a.lang_cli if mode else a.cli, data, mode, a.timeout)

    with ThreadPoolExecutor(a.jobs) as pool:
        while time.monotonic() < deadline:
            batch = []
            for _ in range(a.jobs * 4):
                name, data, mode = rng.choice(corpus)
                batch.append((name, mutate(rng, data), mode))
            for (name, data, mode), (kind, err, secs) in pool.map(one, batch):
                stats["executions"] += 1
                stats["outcomes"][kind] = stats["outcomes"].get(kind, 0) + 1
                per = stats.setdefault("byMode", {}).setdefault(mode or "native", {})
                per[kind] = per.get(kind, 0) + 1
                stats["perSeed"][name] = stats["perSeed"].get(name, 0) + 1
                stats["slowest"] = max(stats["slowest"], round(secs, 3))
                if kind in ("ok", "rejected"):
                    continue
                sig = kind + ":" + (err.split("SUMMARY:")[-1].strip()[:160] if "SUMMARY:" in err else
                                    (err.strip().splitlines() or [""])[0][:160])
                if sig in seen:
                    continue
                seen.add(sig)
                cli = a.lang_cli if mode else a.cli
                small = minimize(cli, data, mode, kind, a.timeout) if kind != "hang" else data
                Path(a.findings).mkdir(parents=True, exist_ok=True)
                digest = hashlib.sha256(small).hexdigest()[:16]
                repro = Path(a.findings) / f"{kind}-{name}-{digest}.bin"
                repro.write_bytes(small)
                stats["findings"].append({"kind": kind, "seed": name, "mode": mode, "bytes": len(small),
                                          "reproducer": str(repro.relative_to(ROOT)) if repro.is_relative_to(ROOT) else str(repro),
                                          "signature": sig, "stderr": err[-1500:]})
                print("FINDING", kind, name, repro, sig, flush=True)
    stats["seconds"] = round(time.monotonic() - started, 1)
    print(json.dumps({k: v for k, v in stats.items() if k not in ("findings",)}, indent=1))
    print("findings:", len(stats["findings"]))
    if a.out:
        Path(a.out).write_text(json.dumps(stats, indent=1) + "\n")
    return 1 if stats["findings"] else 0


if __name__ == "__main__":
    sys.exit(main())
