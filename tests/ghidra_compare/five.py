"""Five functions side by side: source, Ghidra, GHOST.

    python3 tests/ghidra_compare/five.py FULL.json SOURCES > FIVE.md
"""
import json
from pathlib import Path
import re
import sys

PICKED = [("cjson-arm64-O2", "cJSON_GetArraySize", "cJSON.c"), ("heatshrink-arm64-O2", "heatshrink_decoder_sink", "heatshrink_decoder.c"),
          ("zlib-x86_64-O2", "gzbuffer", "gzlib.c"), ("cjson-arm64-O2", "cJSON_Delete", "cJSON.c"), ("zlib-arm64-O2", "adler32_z", "adler32.c")]
rows = {(f["program"], f["name"]): f for f in json.loads(Path(sys.argv[1]).read_text())["functions"]}
print("# Five functions side by side\n\nTool output is unedited. Written by `five.py`.\n")
for program, name, file in PICKED:
    f = rows[program, name]
    text = (Path(sys.argv[2]) / program.split("-")[0] / file).read_text()
    source = re.search(rf"^[^\n;#/ ][^;\n]*\b{name}\)?\s*\([^;{{]*\)\s*\{{.*?^\}}", text, re.S | re.M)[0]
    print(f"## {name}, {program}\n\nSource:\n\n```c\n{source}\n```\n")
    for tool in ("Ghidra", "GHOST"):
        x = f["tools"][tool]
        r = x["run"]
        verdict = "matches the original when run" if r["matched"] else f"compiles, then fails: {r['why']}" if r["compiled"] else f"does not compile: {r['error']}"
        print(f"{tool}: {x['lines']} lines, {x['gotos']} gotos, {x['casts']} casts, {x['registerNames']} register names; {verdict}.\n\n```c\n{x['text'].strip()}\n```\n")
