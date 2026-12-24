"""Check recovered switch destinations against independently named case functions."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

cli = Path(os.environ.get("GHOST_TEST_CLI", "dist/GhostCLI")).resolve()


def analyze(path):
    return json.loads(subprocess.check_output([cli, path]))


def choose(report):
    return next(f for f in report["functions"] if f["name"] == "_choose")


def check_dispatch(path, switch):
    view = json.loads(subprocess.check_output([cli, path, "--function", choose(analyze(path))["address"]]))
    line, = [l for l in view["bestEffort"]["lines"] if l["ir"] == "leave.jump" and l["address"] == switch["dispatch"]]
    assert line["confidence"] == "unverified"
    assert line["switch"] == switch


def offset(report, address):
    for section in report["sections"]:
        delta = int(address, 16) - int(section["address"], 16)
        if 0 <= delta < int(section["fileSize"], 16):
            return int(section["offset"], 16) + delta
    raise AssertionError(address)


with tempfile.TemporaryDirectory() as tmp:
    folder = Path(tmp)
    source = folder / "switch.c"
    # Two labels deliberately share a destination; every other label calls
    # a uniquely named function whose address is independent of the table.
    names = [i if i != 9 else 8 for i in range(24)]
    source.write_text(
        "volatile unsigned value;\n"
        + "".join(f"__attribute__((noinline)) void f{i}(void){{value={i};}}\n"
                  for i in sorted(set(names)))
        + "__attribute__((noinline)) int choose(unsigned x){switch(x){"
        + "".join(f"case {i}:f{n}();break;" for i, n in enumerate(names))
        + "default:return 99;}return 22;}\nint main(int n,char **v){return choose(n);}\n"
    )
    for arch in ("arm64", "x86_64"):
        binary = folder / arch
        subprocess.run(["clang", "-arch", arch, "-O2", source, "-o", binary], check=True)
        report = analyze(binary)
        switch, = choose(report)["switches"]
        check_dispatch(binary, switch)
        cfg = choose(report)["cfg"]
        edges = [e for e in cfg["edges"] if e["kind"]=="case"]
        assert sorted(v for e in edges for v in e["values"])==list(range(len(names)))
        assert len(edges)==len(set(e["to"] for e in edges))
        assert all(e["to"] in cfg["reachable"] for e in edges)
        assert any(e["kind"]=="default" and e["to"]==switch["defaultTarget"] for e in cfg["edges"])
        ins = {i["address"]: i for i in report["instructions"]}
        symbols = {f["address"]: f["name"] for f in report["functions"]}
        assert [case["value"] for case in switch["cases"]] == list(range(len(names)))
        for case, name in zip(switch["cases"], names):
            call = ins[case["target"]]
            assert call["flow"] == "call" and symbols[call["target"]] == f"_f{name}"
        assert "0x63" in ins[switch["defaultTarget"]]["operands"]
        original = binary.read_bytes()
        damaged = bytearray(original)
        pos = offset(report, switch["table"])
        bad = b"\xff" if arch == "arm64" else b"\xff\xff\xff\x7f"
        damaged[pos:pos + len(bad)] = bad
        variant = folder / "bad-entry"
        variant.write_bytes(damaged)
        changed, = choose(analyze(variant))["switches"]
        check_dispatch(variant, changed)
        assert changed["cases"][0]["target"] is None
        assert changed["cases"][1:] == switch["cases"][1:]
        # Replace the unsigned upper-bound test with its opposite.
        guard = ins[switch["address"]]
        pos = offset(report, switch["address"]) + guard["size"]
        damaged = bytearray(original)
        if arch == "arm64":
            damaged[pos] ^= 1
        else:
            assert damaged[pos] in (0x77, 0x0f)
            damaged[pos + (damaged[pos] == 0x0f)] ^= 1
        variant.write_bytes(damaged)
        assert not choose(analyze(variant)).get("switches")
print("PASS 48 compiled case labels, shared destinations, defaults, damaged entries and rejected inverted guards")
