"""Replay the shipped arithmetic labs and inspect ABI entry and diagnostic state."""
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import sys

root = Path(os.environ.get("GHOST_TEST_ROOT", Path(__file__).resolve().parents[1]))
def module(name, file):
    spec = spec_from_file_location(name, root / "Sources/GhostEMU" / file)
    result = module_from_spec(spec)
    sys.modules[name] = result
    spec.loader.exec_module(result)
    return result

lab = module("legacy_audit_guest", "lab.py")
image = module("image_audit_guest", "image_lab.py")
cases = []
def expect(name, condition):
    cases.append({"test": name, "passed": bool(condition)})

for isa in ["arm64", "x86_64"]:
    g = lab.Guest(isa, 3, 5)
    expected_mod = 8 if isa == "x86_64" else 0
    expect(isa + " call frame alignment", int(g.read_registers()["sp"],16) % 16 == expected_mod)
    initial = g.snapshot()
    one = g.run(32)
    g.restore(initial)
    two = g.run(32)
    expect(isa + " full legacy replay", one == two and int(two["return"], 16) == 24)
    other = lab.Guest(isa, 3, 5)
    try:
        other.restore(initial)
        ok = False
    except ValueError:
        ok = True
    expect(isa + " snapshot ownership", ok)
    # Exercise the same read guard covered by the shipped image lab.
    g = image.ImageGuest(isa, 3, 5, 2)
    carrier = "x0" if isa == "arm64" else "rdi"
    g.engine.reg_write(g.ids[carrier], image.HEAP - image.PAGE)
    prior = g.run()
    assert prior["status"] == "fault"
    state = g.snapshot()
    g.restore(state)
    expect(isa + " terminal image fault restored", g.fault == prior["fault"])
    expect(isa + " restored fault is terminal", g.run()["trace"] == [])

print(json.dumps({"checks": cases}, indent=2))
sys.exit(0 if all(row["passed"] for row in cases) else 1)
