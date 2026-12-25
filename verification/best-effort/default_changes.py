"""List differences between the complete default JSON reports from two GHOST CLIs."""
import argparse
import csv
import json
from pathlib import Path
import subprocess
import sys


def changes(before, after):
    """Keep arrays as field names. Give the parent function and each changed key."""
    for key in sorted(before.keys() | after.keys()):
        if key not in before or key not in after:
            yield key
        elif isinstance(before[key], dict) and isinstance(after[key], dict):
            for child in changes(before[key], after[key]):
                yield key + "." + child
        elif before[key] != after[key]:
            yield key


def compare(old, new, program):
    raw = [subprocess.check_output([cli, program, "auto", "0", "65536"]) for cli in (old, new)]
    if raw[0] == raw[1]:
        return
    before, after = map(json.loads, raw)
    functions = []
    for doc in (before, after):
        rows = doc.pop("functions")
        indexed = {f["address"]: f for f in rows}
        if len(indexed) != len(rows):
            raise ValueError(f"Duplicate function address in {program}")
        functions.append(indexed)
    left, right = functions
    fields = list(changes(before, after))
    if list(left) != list(right):
        fields.append("functions.order-or-membership")
    if not fields and left == right:
        fields.append("serialization")
    if fields:
        yield ["report", "", "", "", "", " ".join(fields)]
    for address in sorted(left.keys() | right.keys(), key=lambda s: int(s, 16)):
        a, b = left.get(address, {}), right.get(address, {})
        if a == b:
            continue
        status = [f.get("semantic", {}).get("status", "") for f in (a, b)]
        switches = [len(f.get("switches", [])) for f in (a, b)]
        yield [address, *status, *switches, " ".join(changes(a, b))]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    parser.add_argument("programs", nargs="+", type=Path)
    args = parser.parse_args()
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["image", "address", "before_status", "after_status", "before_switches",
                     "after_switches", "changed_fields"])
    seen = set()
    for program in sorted(args.programs):
        name = program.parent.name if program.name == "program" else program.name
        if name in seen:
            raise ValueError(f"Duplicate image name {name}")
        seen.add(name)
        for row in compare(args.before.resolve(), args.after.resolve(), program):
            writer.writerow([name, *row])


if __name__ == "__main__":
    main()
