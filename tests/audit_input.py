"""Check native input contracts using temporary, never-executed data."""
import json
import os
from pathlib import Path
import struct
import subprocess
import tempfile

CLI = Path(os.environ.get("GHOST_TEST_CLI", "dist/GhostCLI")).resolve()
failures = []
checks = []


def check(name, condition):
    checks.append({"name": name, "pass": bool(condition)})
    if not condition:
        failures.append(name)


def data_image(second_address):
    # Two adjacent, file-backed PE32+ sections whose virtual ranges can overlap.
    image = bytearray(0x600)
    image[0:2] = b"MZ"
    struct.pack_into("<I", image, 60, 0x80)
    image[0x80:0x84] = b"PE\0\0"
    struct.pack_into("<HH", image, 0x84, 0x8664, 2)
    struct.pack_into("<H", image, 0x94, 240)
    struct.pack_into("<H", image, 0x98, 0x20b)
    struct.pack_into("<Q", image, 0x98 + 24, 0x140000000)
    for i, va in enumerate([0x1000, second_address]):
        offset = 0x188 + 40 * i
        image[offset:offset+4] = (b".one", b".two")[i]
        struct.pack_into("<IIII", image, offset+8, 0x180, va, 0x200, 0x200 + i*0x200)
        struct.pack_into("<I", image, offset+36, 0x40000040)
    return image


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    path = root / "regular"
    path.write_bytes(b'\x90\xc3')
    fifo = root / "fifo"
    os.mkfifo(fifo)
    for name, args, expected in [
        ("regular", [path, "x86_64"], 0),
        ("nonregular", [fifo, "x86_64"], 1),
        ("directory", [root, "arm64"], 1),
        ("language invalid budget", ["-", "lua", "0", "-3"], 2),
    ]:
        try:
            p = subprocess.run([CLI, *args], input=b"return 1", capture_output=True, timeout=3)
            check(name, p.returncode == expected)
        except subprocess.TimeoutExpired:
            check(name, False)
    for name, va, expected in [("adjacent virtual sections", 0x1180, 0), ("ambiguous virtual sections", 0x1100, 1)]:
        result = subprocess.run([CLI, "-"], input=data_image(va), capture_output=True, timeout=3)
        contents = json.loads(result.stdout)
        check(name, result.returncode == expected and (("error" in contents) == bool(expected)))
print(json.dumps({"checks": checks, "failures": failures}, indent=2))
if failures:
    raise SystemExit(1)
