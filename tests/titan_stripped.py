"""Measure function entry recovery before and after stripping identical linked zlib code."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import tempfile

from titan_zlib import CLANG, MODULES, stage_sources


def run(*argv):
    return subprocess.check_output(argv, timeout=90)


def inspect(cli, image, reference):
    report = json.loads(run(cli, image))
    section, = [s for s in report["sections"] if s["segment"] == "__TEXT" and s["name"] == "__text"]
    start = int(section["address"], 16)
    size = int(section["fileSize"], 16)
    offset = int(section["offset"], 16)
    reported = {int(fn["address"], 16): fn for fn in report["functions"]
                if start <= int(fn["address"], 16) < start + size}
    reference = {addr: name for addr, name in reference.items() if start <= addr < start + size}
    common = reference.keys() & reported.keys()
    return {"textSHA256": sha256(image.read_bytes()[offset:offset+size]).hexdigest(),
            "address": start, "reference": len(reference), "reported": len(reported), "matched": len(common),
            "onlyReference": [reference[a] for a in sorted(reference.keys() - common)],
            "onlyGhost": sorted(reported.keys() - common),
            "modeledAmongMatches": sum(reported[a]["semantic"]["status"] == "modeled" for a in common),
            "instructionLimitReached": report["info"]["instructionLimitReached"]}


def symbols(image):
    table = run("/usr/bin/nm", "-nm", image).decode()
    return {int(a, 16): name for a, name in re.findall(
        r"^([0-9a-fA-F]+) \(__TEXT,__text\) .* ([_]\S+)$", table, re.M)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("baseline", "candidate", "output"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    engines = {"baseline": args.baseline.resolve(), "candidate": args.candidate.resolve()}
    rows = []
    with tempfile.TemporaryDirectory(prefix="ghost-zlib-discovery-") as tmp:
        folder = Path(tmp)
        stage_sources(Path(__file__).resolve().parent / "corpus/zlib-1.3.1", folder)
        entry = folder / "entry.c"
        entry.write_text('#include "zlib.h"\nint main(int argc,char**argv){return compressBound(argc)==0;}\n')
        for arch in ("arm64", "x86_64"):
            for opt in ("-O0", "-O1", "-O2"):
                for debug in (False, True):
                    image, stripped = folder / "app", folder / "app.stripped"
                    run(CLANG, "-arch", arch, opt, "-g" if debug else "-g0",
                        "-fdebug-prefix-map=" + str(folder) + "=/zlib", "-Wl,-no_uuid",
                        *(folder / module for module in MODULES), entry, "-lz", "-o", image)
                    reference = symbols(image)
                    if "_compressBound" not in reference.values():
                        raise ValueError("Reference symbol missing from linked corpus")
                    run("/usr/bin/strip", "-o", stripped, image)
                    remaining = symbols(stripped)
                    if len(remaining) >= len(reference):
                        raise ValueError("Stripping did not remove any function names")
                    record = {"architecture": arch, "optimization": opt, "debug": debug,
                              "remainingTextSymbols": len(remaining)}
                    for label, engine in engines.items():
                        original, after = (inspect(engine, img, reference) for img in (image, stripped))
                        if (original["address"], original["textSHA256"]) != (after["address"], after["textSHA256"]):
                            raise ValueError("Strip changed text bytes or virtual address")
                        record[label] = {"original": original, "stripped": after}
                    rows.append(record)
    args.output.write_text(json.dumps({"compiler": run(CLANG, "--version").decode().splitlines()[0],
                                      "engines": {k: sha256(p.read_bytes()).hexdigest() for k,p in engines.items()},
                                      "rows": rows}, indent=2) + "\n")


if __name__ == "__main__":
    main()
