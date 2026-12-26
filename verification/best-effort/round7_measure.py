"""Compare complete best-effort exports in alternating order on macOS."""
import argparse
import csv
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time


def measure(cli, program, output):
    args = [cli, program, "auto", "0", "65536", "--best-effort"]
    with output.open("wb") as file:
        start = time.perf_counter_ns()
        with subprocess.Popen(args, stdout=file) as child:
            pid, status, usage = os.wait4(child.pid, 0)
            elapsed = time.perf_counter_ns() - start
            child.returncode = os.waitstatus_to_exitcode(status)
            if child.returncode or pid != child.pid:
                raise RuntimeError(f"export failed for {args}")
    return dict(wall_ns=elapsed, cpu_us=round(1e6 * (usage.ru_utime + usage.ru_stime)),
                peak_rss_bytes=usage.ru_maxrss, json_bytes=output.stat().st_size,
                sha256=hashlib.sha256(output.read_bytes()).hexdigest())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("images", type=Path, nargs="+")
    parser.add_argument("--repeats", type=int, default=3)
    args = parser.parse_args()
    if sys.platform != "darwin" or args.repeats < 1:
        parser.error("use macOS for byte-valued peak RSS and positive repeat count")
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["image", "trial", "variant", "wall_ns", "cpu_us", "peak_rss_bytes", "json_bytes", "sha256"])
    seen = set()
    with tempfile.TemporaryDirectory() as folder:
        for index, program in enumerate(sorted(args.images)):
            name = program.parent.name if program.name == "program" else program.name
            if name in seen:
                parser.error(f"duplicate image {name}")
            seen.add(name)
            digests = {}
            for trial in range(args.repeats):
                variants = [("before", args.before), ("after", args.after)]
                if (index + trial) % 2:
                    variants.reverse()
                for variant, cli in variants:
                    sample = measure(cli.resolve(), program, Path(folder) / "export")
                    if digests.setdefault(variant, sample["sha256"]) != sample["sha256"]:
                        raise RuntimeError(f"unstable export for {variant} {name}")
                    writer.writerow([name, trial + 1, variant, *sample.values()])
                    sys.stdout.flush()


if __name__ == "__main__":
    main()
