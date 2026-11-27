"""Pair warm invocations of the pinned Mach-O fixture on two local checkouts."""
import argparse
from contextlib import ExitStack
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import platform
import random
import select
import statistics
import subprocess
import sys
from time import perf_counter_ns


ROOT = Path(__file__).resolve().parents[1]
ARCHS = ("arm64", "x86_64")
MASK = (1 << 64) - 1


def oracle(values):
    a, b, scale = values
    updated = ((a + 3) * scale) & MASK
    checksum = b ^ updated
    return [a, updated, checksum, (checksum + 1) & MASK]


def invoke_worker(arch):
    # Imported only inside a worker with cwd set to the selected checkout.
    path = Path.cwd() / "Sources/GhostEMU/image_lab.py"
    spec = importlib.util.spec_from_file_location("ghost_bench_image", path)
    lab = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = lab
    spec.loader.exec_module(lab)
    image = lab.load_fixture(arch, "O2")
    print(json.dumps({"imageSha256": sha256(image.bytes).hexdigest(),
                      "sourceSha256": lab.SOURCE_HASH, "unicorn": lab.uc.__version__}), flush=True)
    for line in sys.stdin:
        values = json.loads(line)
        guest = lab.ImageGuest(arch, *values, optimization="O2")
        initial = guest.snapshot()
        warmup = guest.run()
        assert warmup["status"] == "returned", warmup
        guest.restore(initial)
        start = perf_counter_ns()
        run = guest.run()
        elapsed = perf_counter_ns() - start
        assert run["status"] == "returned", run
        actual = [int(x, 16) for x in [*run["sample"], run["result"]]]
        assert actual == oracle(values)
        assert run["trace"] == warmup["trace"]
        print(json.dumps({"ns": elapsed, "instructions": run["instructionCount"]}), flush=True)


class Worker:
    def __init__(self, checkout, arch):
        interpreter = checkout / ".deps/bin/python"
        self.child = subprocess.Popen(
            [interpreter, "-I", Path(__file__).resolve(), "--worker", arch],
            cwd=checkout, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)

    def receive(self):
        ready, _, _ = select.select([self.child.stdout], [], [], 50)
        if not ready:
            raise TimeoutError("Guest benchmark worker did not respond within 50 seconds")
        response = self.child.stdout.readline()
        if not response:
            raise RuntimeError("Guest benchmark worker exited without a result")
        return json.loads(response)

    def sample(self, values):
        self.child.stdin.write(json.dumps(values) + "\n")
        self.child.stdin.flush()
        return self.receive()

    def close(self):
        try:
            self.child.stdin.close()
        except BrokenPipeError:
            pass
        try:
            self.child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.child.kill()
            self.child.wait()
            raise
        finally:
            self.child.stdout.close()
        if self.child.returncode:
            raise RuntimeError(f"Guest benchmark worker exited with {self.child.returncode}")


def summary(samples):
    values = sorted(samples)
    median = statistics.median(values)
    return {"medianNs": median, "madNs": statistics.median(abs(x - median) for x in values),
            "p95Ns": values[(95 * len(values) + 99) // 100 - 1],
            "minNs": values[0], "maxNs": values[-1]}


def main(baseline):
    rng = random.Random(810113)
    samples = [(0, 0, 0), (MASK, MASK, MASK), (1 << 63, 0, 1)]
    samples.extend(tuple(rng.getrandbits(64) for _ in range(3)) for _ in range(18))
    results = []
    for arch in ARCHS:
        workers = {}
        with ExitStack() as cleanup:
            for label, checkout in [("baseline", baseline), ("candidate", ROOT)]:
                workers[label] = Worker(checkout, arch)
                cleanup.callback(workers[label].close)
            images = {label: worker.receive() for label, worker in workers.items()}
            assert images["baseline"] == images["candidate"], images
            pairs = []
            for i, values in enumerate(samples):
                order = ("baseline", "candidate") if i % 2 == 0 else ("candidate", "baseline")
                pair = {label: workers[label].sample(values) for label in order}
                assert pair["baseline"]["instructions"] == pair["candidate"]["instructions"]
                pairs.append(pair)
            times = {label: summary([pair[label]["ns"] for pair in pairs]) for label in workers}
            results.append({"isa": arch, "inputs": samples, "pairedTrials": len(pairs),
                            "image": images["baseline"], "baseline": times["baseline"],
                            "candidate": times["candidate"],
                            "candidateMinusBaseline": summary([p["candidate"]["ns"] - p["baseline"]["ns"] for p in pairs]),
                            "samples": pairs})
    checkouts = {}
    for label, repo in (("baseline", baseline), ("candidate", ROOT)):
        revision = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"], text=True)
        checkouts[label] = {"commit": revision.strip(), "sourcesSha256": {
            name: sha256((repo / "Sources/GhostEMU" / name).read_bytes()).hexdigest()
            for name in ("image_lab.py", "lab.py")}}
    return {
        "checkouts": checkouts, "clock": "time.perf_counter_ns",
        "host": {"os": platform.mac_ver()[0], "machine": platform.machine(),
                 "python": sys.version.split()[0]},
        "baseline": str(baseline), "candidate": str(ROOT), "results": results,
        "measured": "ImageGuest.run() including bounded single-step tracing, register reads and result construction",
        "setup": "Both workers precompile, map and execute once per input outside timing and restore the same guest. Measured run follows restore on that engine. Worker startup and IPC excluded.",
        "limitations": "One owned O2 scalar image per ISA, ordinary host scheduling, no architectural CPU-cycle counter. Paired differences have no causality attribution.",
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--baseline", type=Path)
    group.add_argument("--worker", choices=ARCHS)
    args = parser.parse_args()
    if args.worker:
        invoke_worker(args.worker)
    else:
        print(json.dumps(main(args.baseline.resolve()), indent=2))
