"""The 64 MiB report cap drops whole best-effort bodies, deterministically."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
LIMIT = 64 * 1024 * 1024

with tempfile.TemporaryDirectory(prefix="ghost-cap-") as temp:
    source, obj = Path(temp) / "big.s", Path(temp) / "big.o"
    names = [f"_f{n:03}" for n in range(202)]
    # Sizes vary so that a later small body can fit after a large one does not.
    body = []
    for n, name in enumerate(names):
        # Modeled neighbours carry SSA tables, which fill the report quickly.
        middle = " bswap r9\n" if n % 2 else " xor r9,r10\n"
        body.append(f".globl {name}\n{name}:\n" +
                    (middle + " add r9,r10\n") * (200 if n % 4 != 3 else 40) + " mov rax,r9\n ret\n")
    source.write_text(".intel_syntax noprefix\n" + "".join(body))
    subprocess.run(["clang", "-arch", "x86_64", "-c", source, "-o", obj], check=True, timeout=60)
    with ThreadPoolExecutor(2) as pool:
        runs = list(pool.map(lambda _: subprocess.run([CLI, obj, "auto", "0", "65536", "--best-effort"], check=True,
                                                      capture_output=True, timeout=60).stdout, range(2)))

assert runs[0] == runs[1], "the cap must choose the same bodies on every run"
assert len(runs[0]) <= LIMIT, len(runs[0])
kept, dropped = [], []
for f in json.loads(runs[0])["functions"]:
    s = f["semantic"]
    if s["status"] == "modeled":
        assert "bestEffort" not in s
        continue
    assert s["status"] == "partial" and s["ir"], f["name"]
    b = s["bestEffort"]
    if b["status"] == "available":
        texts = [line["text"] for line in b["lines"]]
        # Whole bodies only: every unsupported instruction and the return.
        opaque = sum(row["op"] == "opaque" for row in s["ir"])
        assert sum("__bswap64(r9);" in t for t in texts) == opaque and texts[-1] == "return rax;", f["name"]
        kept.append(f["name"])
    else:
        assert set(b) == {"status", "reason"} and "64 MiB" in b["reason"], b
        dropped.append(f["name"])
assert kept and dropped, (len(kept), len(dropped), len(runs[0]))
print(f"PASS report cap: {len(runs[0])} bytes, {len(kept)} whole bodies kept, {len(dropped)} omitted with a reason, "
      f"identical runs {hashlib.sha256(runs[0]).hexdigest()[:12]}")
