"""Opt-in PE study with Clang, LLD's COFF driver and GhostCLI. See docs/WINDOWS_ACCURACY.md."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
CLI = Path(os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")).resolve()
CLANG = os.environ.get("CC", "clang")
LINKER = os.environ.get("PE_LINKER", "lld-link")
DRIVER = [LINKER] + (["-flavor", "link"] if Path(LINKER).name in ("rust-lld", "lld") else [])
TARGETS = {"x86_64": "x64", "i686": "x86", "aarch64": "arm64"}


def build(work, target, level):
    work.mkdir()
    for module in ("probe", "client"):
        subprocess.run([CLANG, "-target", target + "-pc-windows-msvc", "-" + level,
                        "-ffreestanding", "-fno-stack-protector", "-funwind-tables",
                        "-c", HERE / (module + ".c"), "-o", module + ".obj"], cwd=work, check=True)
        flags = (["/dll", "/noentry", "/out:probe.dll", "/implib:probe.lib"] if module == "probe" else
                 ["/entry:entry", "/subsystem:console", "/out:client.exe", "probe.lib"])
        subprocess.run([*DRIVER, "/threads:1", "/timestamp:0", "/nodefaultlib", "/opt:noicf",
                        "/machine:" + TARGETS[target], "/map:" + module + ".map",
                        "/def:" + str(HERE / (module + ".def")), module + ".obj", *flags],
                       cwd=work, check=True)
    for path in ("probe.dll", "client.exe"):
        raw = subprocess.check_output([CLI, work / path, "--best-effort"])
        (work / (path + ".json")).write_bytes(raw)


def symbols(work, name):
    # Only public functions contributed by the C object. A linker-generated
    # import thunk or a data symbol does not count as a missing source function.
    lines = (work / (name + ".map")).read_text().splitlines()
    code = {row.split(":")[0].strip() for row in lines if row.strip().endswith("CODE")}
    found = {}
    for row in lines:
        fields = row.split()
        if len(fields) >= 4 and fields[0].split(":")[0] in code and fields[-1] == name + ".obj":
            found[fields[1].lstrip("_")] = int(fields[2], 16)
    assert len(found) == 7, (name, found)
    return found


def inspect(work, target, module):
    filename = "probe.dll" if module == "probe" else "client.exe"
    data = json.loads((work / (filename + ".json")).read_bytes())
    arch = {"i686": "x86", "x86_64": "x86_64", "aarch64": "arm64"}[target]
    assert data["info"]["architecture"] == arch
    assert data["info"]["format"] == ("PE32" if arch == "x86" else "PE32+")
    assert data["info"]["abiHint"] == ("Microsoft x64" if arch == "x86_64" else "unknown")
    expected = symbols(work, module)
    functions = {int(f["address"], 16): f["semantic"] for f in data["functions"]}
    observed = {name: functions.get(addr, {}) for name, addr in expected.items()}
    starts = [name for name, s in observed.items() if s]
    modeled = [name for name, s in observed.items() if s.get("status") == "modeled"]
    best = [name for name, s in observed.items() if s.get("bestEffort", {}).get("lines")]
    print(work.name, filename, "starts", len(starts), "modeled", len(modeled),
          "best-effort", len(best), "missing", sorted(set(expected) - set(starts)))
    return data, observed


def check_client(target, data, client):
    imports = {s["name"] for s in data["symbols"] if s["name"].startswith("probe.dll!")}
    assert imports == {"probe.dll!" + s for s in ("six", "make_pair", "read_pair", "add_more", "#77", "ExitThread")}
    assert data["relocations"]
    forwarded, = [s for s in data["symbols"] if s["name"] == "forwarded"]
    print("  forwarded", forwarded.get("address"), forwarded.get("kind"))
    if target != "x86_64":
        return

    def calls(name):
        lines = client[name]["bestEffort"]["lines"]
        out = [row["call"] for row in lines if "call" in row]
        assert out and all(row["confidence"] == "unverified" for row in lines if "call" in row)
        return out

    for name in ("stack_call", "var_call"):
        call, = calls(name)
        assert call["convention"] == "Microsoft x64"
        assert [a["register"] for a in call["arguments"]] == ["rcx", "rdx", "r8", "r9"]
        assert [a["offset"] for a in call["stackArguments"]] == [32, 40]
        print(" ", name, call.get("import") or "import unresolved", "slots 32,40")
    pair = calls("pair_call")
    assert [call["import"] for call in pair] == ["probe.dll!make_pair", "probe.dll!read_pair"]
    assert [[a["register"] for a in call["arguments"]] for call in pair] == [["rcx", "rdx", "r8"], ["rcx"]]
    ordinal, = calls("ordinal_call")
    assert ordinal["import"] == "probe.dll!#77"
    if not ordinal["arguments"]:
        print("  GAP incoming rcx omitted on ordinal_call")
    same, = calls("same_name")
    assert same["import"] == "probe.dll!ExitThread" and same["returns"] == "not known", same
    fallthrough = client["same_name"]["bestEffort"]["lines"]
    assert any(l["ir"].startswith("add.") and "11" in l["text"] for l in fallthrough), fallthrough
    assert any(l["ir"].startswith("return.") for l in fallthrough), fallthrough


def pair_checks(work, pair):
    # Host-side comparison of the two live registers. Observe x1 at the
    # marked return without supplying any missing value from the fixture.
    assert pair["status"] == "partial" and not pair["lines"] and not pair["normalizedDigest"]
    diagnostic, = pair["diagnostics"]
    lines = pair["bestEffort"]["lines"]
    assert "x1" in diagnostic["reason"]
    assert any(l["address"] == diagnostic["address"] and l["text"].startswith("x1 = ") for l in lines)
    assert lines[-1]["confidence"] == "inferred" and "possible second result in x1" in lines[-1]["text"]
    assert lines[-1]["text"].startswith("return x0;")
    body = "\n".join(l["text"] for l in lines[:-1])
    driver = """
#include <stdint.h>
#include "probe.c"
static uint64_t recovered(uint64_t in_x0, uint64_t in_x1, uint64_t *high) {
    uint64_t frame[4], in_sp = (uintptr_t)(frame + 4);
""" + body + "\n*high = x1;\n" + lines[-1]["text"] + """
}
int main(void) {
    uint64_t a = 1, b = 0, high;
    for (int i = 0; i < 256; ++i) {
        Pair expected = make_pair(a, b);
        if (recovered(a, b, &high) != expected.a || high != expected.b) return 1;
        a = a * 6364136223846793005ull + 1;
        b = (b + 37) ^ (a >> 5);
    }
    return 0;
}
"""
    for damaged in (False, True):
        source = driver.replace("*high = x1;", "*high = x1 ^ 1;") if damaged else driver
        (work / "pair.c").write_text(source)
        subprocess.run([CLANG, "-O0", "-I", HERE, "pair.c", "-o", "pair"], check=True, cwd=work)
        assert subprocess.run([work / "pair"]).returncode == int(damaged)
    print("  make_pair matched both words on 256 inputs and detected a flipped bit in the high word")


def scalar_checks(work, target, functions):
    # Rebuild only simple modeled leaves with known scalar register carriers.
    # These are host C comparisons. Never load the PE or fill a missing effect.
    cases = {
        "four": ("a,b,c,d", "a,b,c,d"),
        "six": ("a,b,c,d,e,f", "a,b,c,d,e,f"),
        "ExitThread": ("(unsigned)a", "(unsigned)a"),
        "read_pair": ("a,b", "(Pair){a,b}"),
    }
    wrappers, checks = [], []
    for name, (arguments, source_args) in cases.items():
        semantic = functions[name]
        if semantic.get("status") != "modeled":
            continue
        if name == "ExitThread":
            regs = ["ecx" if target == "x86_64" else "w0"]
            word = "uint32_t"
        else:
            regs = ["rcx", "rdx", "r8", "r9"] if target == "x86_64" else ["x" + str(i) for i in range(6)]
            word = "uint64_t"
        regs = regs[:len(arguments.split(","))]
        assert set(regs) == set(semantic["inputs"]), (name, semantic["inputs"])
        params = ", ".join(word + " in_" + r for r in regs)
        body = "\n".join(row["text"] for row in semantic["lines"])
        wrappers.append(f"static {word} recovered_{name}({params}) {{\n{body}\n}}")
        checks.append(f'if (recovered_{name}({arguments}) != {name}({source_args})) return {len(checks)+1};')
    if not checks:
        return 0
    driver = """
#include <stdint.h>
#include "probe.c"
""" + "\n".join(wrappers) + """
static W state = 7;
static W next(void) { return state = state * 6364136223846793005ull + 1; }
int main(void) {
    const W edges[] = {0, 1, 255, 65535, 0xffffffff, 1ull << 63, ~0ull};
    for (int i = 0; i < 256; ++i) {
        W a = i < 7 ? edges[i] : next(), b = next(), c = next(), d = next(), e = next(), f = next();
""" + "\n".join(checks) + """
    }
    return 0;
}
"""
    (work / "host.c").write_text(driver)
    subprocess.run([CLANG, "-O0", "-I", HERE, "host.c", "-o", "host"], check=True, cwd=work)
    subprocess.run([work / "host"], check=True)
    return len(checks)


def run(root):
    count = 0
    for target in TARGETS:
        for level in ("O0", "O2"):
            work = root / (target + "-" + level)
            build(work, target, level)
            _, probe = inspect(work, target, "probe")
            data, client = inspect(work, target, "client")
            check_client(target, data, client)
            if target == "aarch64":
                pair_checks(work, probe["make_pair"])
            count += scalar_checks(work, target, probe)
    print(count, "modeled scalar leaves matched 256 host C comparisons each")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--keep", type=Path, help="new directory for images, maps, host checks and JSON")
    args = parser.parse_args()
    if not __debug__:
        parser.error("assertions must be enabled")
    if args.keep:
        args.keep.mkdir()
        run(args.keep.resolve())
    else:
        with tempfile.TemporaryDirectory() as tmp:
            run(Path(tmp))
