"""Rules of the readable view, and the links from its lines to the evidence.

The pass is compiled on its own, so that lines can be given to it directly,
including forms that the engine does not print yet.
"""
import json
import os
from pathlib import Path
import random
import re
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

from readable_cli import CLI

ROOT = Path(__file__).resolve().parents[1]
CORE = Path(os.environ.get("GHOST_READABLE_SOURCE", ROOT / "Sources/GhostCore/Readable.mm"))
DRIVER = r"""
#include "GhostCore.h"
#include <iostream>
#include <iterator>
#include <string>
int main() { std::string in{std::istreambuf_iterator<char>(std::cin), {}}; char *out = ghost_readable_function(in.c_str()); std::cout << out; free(out); }
"""
NAMES = ["uint64_t x0 = in_x0;", "uint64_t x1 = in_x1;", "uint64_t x8;", "uint64_t cmp_l;", "uint64_t cmp_r;", "flags_t flags;", "vector_t xmm0 = in_xmm0;", "vector_t xmm1;"]
# One line in, one line out. A line that maps to itself must not change.
SAME = object()
RULES = {
    # Conversions that C already does.
    "x0 = (uint32_t)(((uint32_t)(x0) + (uint32_t)(1u)));": "x0 = (uint32_t)x0 + 1;",
    "x0 = (uint32_t)(x1);": "x0 = (uint32_t)x1;",
    "x0 = (uint64_t)((uint32_t)(x1) << 3);": "x0 = (uint32_t)x1 << 3;",
    "x0 = ((uint64_t)(x0) & (uint64_t)(255ull));": "x0 = x0 & 255;",
    "*(uint32_t *)(x0 + 4) = (uint32_t)(x1);": "*(uint32_t *)(x0 + 4) = x1;",
    "x8 = (uint32_t)(*(uint32_t *)(x0));": "x8 = *(uint32_t *)x0;",
    # Conversions that change the value stay.
    "x0 = (uint64_t)((uint8_t)(x1));": "x0 = (uint8_t)x1;",
    "x0 = (uint32_t)(x0 + x1);": "x0 = (uint32_t)(x0 + x1);",
    "x0 = x0 + (uint64_t)((uint8_t)(x1));": "x0 = x0 + (uint8_t)x1;",
    "x0 = (uint64_t)((uint8_t)((uint8_t)(x0) + (uint8_t)(x1)));": "x0 = (uint8_t)((uint8_t)x0 + (uint8_t)x1);",
    "x0 = (uint64_t)((uint128_t)x0 * x1 >> 64);": "x0 = (uint64_t)(((uint128_t)x0 * x1) >> 64);",
    "x0 = (uint64_t)((uint64_t)(uint32_t)x0 * (uint32_t)x1);": "x0 = (uint64_t)(uint32_t)x0 * (uint32_t)x1;",
    "x0 = (uint64_t)((uint32_t)(0u) - (uint32_t)(x1));": "x0 = 0 - (uint32_t)x1;",
    "x0 = (x0 & ~255ull) | ((uint32_t)(x1) == (uint32_t)(x8) ? 1ull : 0ull);": "x0 = (x0 & ~255ull) | ((uint32_t)x1 == (uint32_t)x8 ? 1 : 0ull);",
    # Numbers.
    "x0 = 18446744073709551615ull;": "x0 = 0xffffffffffffffff;",
    "x0 = 9999ull;": "x0 = 9999;",
    "return 4294967295ull;": "return 0xffffffff;",
    # Signed order, arithmetic shift and sign extension.
    "if (((uint32_t)(cmp_l) ^ 2147483648u) < ((uint32_t)(cmp_r) ^ 2147483648u)) goto block_1;": "if ((int32_t)cmp_l < (int32_t)cmp_r) goto block_1;",
    "if (((uint64_t)(x0) ^ 9223372036854775808ull) >= 9223372036854775803ull) goto block_1;": "if ((int64_t)x0 >= -5) goto block_1;",
    "if (((uint64_t)(x0) ^ 9223372036854775808ull) > 0ull) goto block_1;": "if ((x0 ^ 0x8000000000000000) > 0) goto block_1;",
    "if (((uint32_t)(x0) ^ 2147483648u) == 5u) goto block_1;": "if (((uint32_t)x0 ^ 0x80000000) == 5) goto block_1;",
    "x0 = (((uint64_t)(x0) ^ 9223372036854775808ull) >> 3) - (9223372036854775808ull >> 3);": "x0 = (int64_t)x0 >> 3;",
    "x0 = (((uint64_t)(x0) ^ 9223372036854775808ull) >> 3) - (9223372036854775808ull >> 4);": "x0 = ((x0 ^ 0x8000000000000000) >> 3) - (0x8000000000000000ull >> 4);",
    "x0 = (((x1 & 4294967295ull) ^ 2147483648ull) - 2147483648ull);": "x0 = (int32_t)x1;",
    "x0 = (uint32_t)((((x1 & 255ull) ^ 128ull) - 128ull));": "x0 = (uint32_t)(int8_t)x1;",
    "x0 = (((x1 & 255ull) ^ 64ull) - 64ull);": "x0 = ((x1 & 255) ^ 64) - 64;",
    "x0 = (((x1 & 255ull) ^ 64ull) - 128ull);": "x0 = ((x1 & 255) ^ 64) - 128;",
    # Conditions.
    "if (!((uint64_t)(x0) == (uint64_t)(0ull))) {": "if (x0 != 0) {",
    "} while (!((uint32_t)(x0) < (uint32_t)(x1)));": "} while ((uint32_t)x0 >= (uint32_t)x1);",
    "if (__cond_b_gt(flags)) break;": SAME,
    "if ((flags & 536870912ull) != 536870912ull) goto block_1;": "if ((flags & 0x20000000ull) != 0x20000000ull) goto block_1;",
    "if (x0 == 0ull || (x0 == 5ull && x1 == 1ull)) raise_divide_error();": "if (x0 == 0 || (x0 == 5 && x1 == 1)) raise_divide_error();",
    # Never touched: marks on arguments, unmodeled operations, vectors, new forms.
    "x0 = __call(x0 /* likely */, (uint64_t)(x1) /* possible */); /* imported _f */": SAME,
    "(x0, x1) = __ldp(x8, 16); /* ldp */": SAME,
    'xmm0 = __fmov_d("#1.5", xmm0);': SAME,
    "memcpy(&xmm0, (void *)(x0), 16);": SAME,
    "memcpy((void *)(x0 + 16), &xmm0, 16); /* stored */": SAME,
    "xmm0 = xmm0 ^ xmm1;": SAME,
    "x0 = (uint64_t)(xmm0);": "x0 = (uint64_t)xmm0;",
    "x0 = unknown_name + 1ull;": SAME,
    "x0 = x1 + 1ull; x1 = 2ull;": SAME,
    "x0 = (float)(x1);": SAME,
    "x0 = f(x1);": SAME,
    "asm { x0 }": SAME,
}
RULES = {k: (v if v is SAME or v.endswith((";", "{")) else v + ";") for k, v in RULES.items()}


def run(*args, **more):
    return subprocess.run([str(a) for a in args], capture_output=True, text=True, timeout=100, **more)


def build(tmp):
    capstone = next((ROOT / ".deps").glob("lib/python*/site-packages/capstone/include"))
    (tmp / "driver.mm").write_text(DRIVER)
    made = run("clang++", "-std=c++23", "-O1", "-fobjc-arc", "-fsanitize=undefined,address", "-I", ROOT / "Sources/GhostCore", "-I", ROOT / "Sources/GhostCore/include",
               "-I", capstone, CORE, tmp / "driver.mm", "-framework", "Foundation", "-o", tmp / "readable")
    assert made.returncode == 0, made.stderr[:3000]


def view(tmp, lines):
    """Lines are text, or (text, confidence, ir)."""
    rows = [{"text": n, "ir": "variable", "address": "0x0", "confidence": "modeled"} for n in NAMES]
    for i, line in enumerate(lines):
        text, confidence, ir = line if isinstance(line, tuple) else (line, "modeled", "copy.u64")
        rows.append({"text": text, "ir": ir, "address": hex(4 * i), "confidence": confidence, **({"why": f"why {i}"} if confidence == "unverified" else {})})
    body = {"bestEffort": {"status": "available", "lines": rows}}
    done = run(tmp / "readable", input=json.dumps(body))
    assert done.returncode == 0 and not done.stderr, done.stderr[:2000]
    out = json.loads(done.stdout)["bestEffort"]
    assert out["lines"] == rows
    check(out)
    return [l for l in out["readable"]["lines"] if l["from"][0] >= len(NAMES)], out["readable"]


ORDER = ["modeled", "inferred", "unverified"]


def check(body):
    """What must hold for every body."""
    rows, shown = body["lines"], body["readable"]
    assert shown["status"] == "available", shown
    hidden = [h["line"] for h in shown["hidden"]]
    linked = [n for l in shown["lines"] for n in l["from"]]
    # Every original line exactly once at this stage, shown lines in their order.
    assert sorted(hidden + linked) == list(range(len(rows))), "a line is lost or repeated"
    assert linked == sorted(linked), "lines changed places"
    assert all(h["reason"] for h in shown["hidden"])
    for n in hidden:
        assert rows[n]["confidence"] == "modeled" and rows[n]["ir"] in ("label", "jump"), rows[n]
    for l in shown["lines"]:
        sources = [rows[n] for n in l["from"]]
        assert l["confidence"] == max((s["confidence"] for s in sources), key=ORDER.index), l
        assert l["address"] == sources[0]["address"]
        assert l.get("why", "") == " ".join(dict.fromkeys(s["why"] for s in sources if "why" in s)), l
        for pattern in (r"/\*.*?\*/", r"\b__\w+\b", r"\braise_\w+", r"\bmemcpy\b"):
            assert re.findall(pattern, l["text"]) == [m for s in sources for m in re.findall(pattern, s["text"])], (l, sources)
        # The same loads and stores, by width.
        assert re.findall(r"\*\(\w+ \*\)", l["text"]) == [m for s in sources for m in re.findall(r"\*\(\w+ \*\)", s["text"])], (l, sources)


def rules(tmp):
    def one(item):
        given, wanted = item
        lines, _ = view(tmp, [given, "block_1:", "goto block_1;"] if "goto" in given else [given])
        assert lines[0]["text"] == (given if wanted is SAME else wanted), (given, lines[0]["text"])
    with ThreadPoolExecutor(6) as pool:
        list(pool.map(one, RULES.items()))
    return len(RULES)


def jumps(tmp):
    m, label, jump, branch = "modeled", "label", "jump", "branch"
    def texts(*lines):
        return [l["text"] for l in view(tmp, lines)[0]]
    # A jump to the next line, and a label that nothing uses.
    assert texts(("block_0:", m, label), ("goto block_1;", m, jump), ("block_1:", m, label), "x0 = 1ull;") == ["x0 = 1;"]
    # Another jump still needs the label.
    assert texts(("goto block_1;", m, jump), ("block_1:", m, label), ("goto block_1;", m, jump)) == ["block_1:", "goto block_1;"]
    # A jump over a statement stays, also when the statement cannot be read.
    for between in ("x0 = 1;", "asm;", "/* padding */"):
        assert texts(("goto block_1;", m, jump), between, ("block_1:", m, label)) == ["goto block_1;", between, "block_1:"]
    # A branch over a jump is turned around, with the weaker label and its reason.
    pair = [("if (x0 == 0ull) goto block_1;", "unverified", branch), ("goto block_2;", m, jump), ("block_1:", m, label), "x0 = 1;", ("block_2:", m, label)]
    lines, _ = view(tmp, pair)
    assert [l["text"] for l in lines] == ["if (x0 != 0) goto block_2;", "x0 = 1;", "block_2:"]
    assert lines[0]["confidence"] == "unverified" and lines[0]["why"] == "why 0" and len(lines[0]["from"]) == 2
    lines, _ = view(tmp, [("if (__cond_x(flags)) goto block_1;", "inferred", branch), *pair[1:]])
    assert lines[0]["text"] == "if (!__cond_x(flags)) goto block_2;" and lines[0]["confidence"] == "inferred"
    lines, _ = view(tmp, [("if (x0 == 0) goto block_1;", m, branch), ("goto block_2;", "unverified", jump), *pair[2:]])
    assert lines[0]["confidence"] == "unverified" and lines[0]["why"] == "why 1"
    # Not when the condition cannot be read, or the branch goes elsewhere.
    assert texts(("if (f(x0)) goto block_1;", m, branch), *pair[1:])[:2] == ["if (f(x0)) goto block_1;", "goto block_2;"]
    assert texts(("if (x0 == 0) goto block_2;", m, branch), ("goto block_1;", m, jump), "x0 = 1;", ("block_1:", m, label), ("block_2:", m, label))[:2] == [
        "if (x0 == 0) goto block_2;", "goto block_1;"]
    # Lines that are not modeled are never hidden.
    assert texts(("goto block_1;", "unverified", jump), ("block_1:", "inferred", label)) == ["goto block_1;", "block_1:"]
    assert texts(("block_1:", "inferred", label), "x0 = 1;") == ["block_1:", "x0 = 1;"]
    # Bodies without lines, and documents that are not bodies.
    for given in ({"bestEffort": {"status": "unavailable", "reason": "r"}}, {"bestEffort": {}}):
        out = json.loads(run(tmp / "readable", input=json.dumps(given)).stdout)
        assert out["bestEffort"].pop("readable")["status"] == "unavailable" and out == given
    for given in ('{"error":"x"}', "[]", "not json", ""):
        assert run(tmp / "readable", input=given).stdout == given
    deep = "x0 = " + "(" * 5000 + "x0" + ")" * 5000 + ";"
    assert texts(deep) == [deep]


def expression(r, depth):
    """A random expression without undefined behavior, in the engine's forms."""
    e = lambda: expression(r, depth - 1)
    if depth <= 0 or r.random() < 0.12:
        value = r.choice([0, 1, 2, 5, 31, 127, 128, 255, 256, 9999, 10000, 65535, 2**31 - 1, 2**31, 2**32 - 1, 2**32, 2**63 - 1, 2**63, 2**64 - 1, r.getrandbits(64), r.getrandbits(32)])
        return r.choice(["x0", "x1", "x8", f"{value}ull", f"{value & 0xffffffff}u", hex(value) + "ull", str(value % 100)])
    sign = r.choice([32, 64])
    top, u = (str(2**31) + "u", "uint32_t") if sign == 32 else (str(2**63) + "ull", "uint64_t")
    kind = r.randrange(11)
    if kind <= 1:
        return f"({r.choice(['uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint128_t', 'int128_t'])})({e()})"
    if kind == 2:
        return f"({u})({e()}) {r.choice(['<<', '>>'])} {r.randrange(sign)}"
    if kind == 3:
        return f"(({u})({e()}) ^ {top}) {r.choice(['<', '<=', '>', '>=', '=='])} " + r.choice([f"(({u})({e()}) ^ {top})", top, "5u", f"({u})({e()})"])
    if kind == 4:
        n, k = r.randrange(sign), r.randrange(sign)
        return f"((({u})({e()}) ^ {top}) >> {n}) - ({top} >> {r.choice([n, n, n, k])})"
    if kind == 5:
        b = r.choice([8, 16, 32])
        return f"((({e()}) & {2**b - 1}ull) ^ {2**(b - 1)}ull) - {2**(b - r.choice([1, 1, 1, 2]))}ull"
    if kind == 6:
        return f"({e()}) ? ({e()}) : ({e()})"
    if kind == 7:
        return r.choice(["!", "~", "!!"]) + f"({e()})"
    if kind == 8:
        return f"(int{sign}_t)({e()}) >> {r.randrange(sign)}"
    if kind == 9:
        return f"({e()}) {r.choice(['<', '<=', '>', '>=', '==', '!=', '&&', '||'])} ({e()})"
    return f"({e()}) {r.choice(['+', '-', '*', '&', '|', '^'])} ({e()})"


def fuzz(tmp, count=6000, seed=20261222):
    """Original and shortened expressions, compiled and evaluated side by side."""
    r = random.Random(seed)
    given = [expression(r, r.randrange(1, 5)) for _ in range(count)]
    forms = [("x0 = {};", "x = {};"), ("*(uint8_t *)(x0) = {};", "m8 = {};"), ("*(uint32_t *)(x0) = {};", "m32 = {};"), ("return {};", "x = {};")]
    pairs = [(e, *forms[i % len(forms)]) for i, e in enumerate(given)]
    shown, _ = view(tmp, [form.format(e) for e, form, _ in pairs])
    changed, functions = 0, []
    for i, ((e, form, place), line) in enumerate(zip(pairs, shown)):
        text = line["text"]
        changed += text != form.format(e)
        value = text[len("return "):-1] if text.startswith("return ") else text[text.index(" = ") + 3:-1]
        assert len(value) <= len(e) + 8 * e.count("ull") + 40, (e, value)
        functions.append(f"static u64 a{i}(u64 x0, u64 x1, u64 x8) {{ R; {place.format(e)} return x + m8 + m32; }}\n"
                         f"static u64 b{i}(u64 x0, u64 x1, u64 x8) {{ R; {place.format(value)} return x + m8 + m32; }}")
    parts = 6

    def part(k):
        own = range(k, count, parts)
        source = tmp / f"fuzz{k}.c"
        source.write_text("""#include <stdint.h>
#include <stdio.h>
typedef uint64_t u64; typedef unsigned __int128 uint128_t; typedef __int128 int128_t;
#define R u64 x = 0; uint8_t m8 = 0; uint32_t m32 = 0
""" + "\n".join(functions[i] for i in own) + """
typedef u64 f(u64, u64, u64); static struct { int id; f *a, *b; } all[] = {""" + ", ".join(f"{{{i}, a{i}, b{i}}}" for i in own) + """};
static u64 s = 88172645463325252ull; static u64 next(void) { s ^= s << 13; s ^= s >> 7; s ^= s << 17; return s; }
int main(void) {
  static const u64 edge[] = {0, 1, 2, 127, 128, 255, 256, 32767, 32768, 65535, 0x7fffffff, 0x80000000, 0xffffffff, 0x100000000, ~0ull >> 1, 1ull << 63, ~0ull};
  for (unsigned i = 0; i < sizeof all / sizeof *all; i++) for (int n = 0; n < 400; n++) {
    u64 v[3]; for (int k = 0; k < 3; k++) v[k] = next() % 3 ? edge[next() % 17] : next();
    if (all[i].a(v[0], v[1], v[2]) != all[i].b(v[0], v[1], v[2])) { printf("%d\\n", all[i].id); break; }
  }
}""")
        # Not -O0: there, clang 21 takes the wrong side of (int64_t)(uint32_t)(i >> 8) < 0 ? a : b.
        made = run("clang", "-O1", "-fwrapv", "-w", "-ferror-limit=3", source, "-o", tmp / f"fuzz{k}")
        assert made.returncode == 0, re.findall(r".*error:.*\n.*", made.stderr)
        return run(tmp / f"fuzz{k}").stdout.split()

    with ThreadPoolExecutor(parts) as pool:
        wrong = [int(i) for out in pool.map(part, range(parts)) for i in out]
    assert not wrong, [(pairs[i][0], shown[i]["text"]) for i in sorted(wrong, key=lambda i: len(given[i]))[:5]]
    assert changed > count / 2, changed
    return count, changed


def bodies(tmp):
    """The option on real files: links hold, and nothing else in the reply changes."""
    zlib, total = ROOT / "tests/corpus/zlib-1.3.1", 0
    work = []
    for arch in ("arm64", "x86_64"):
        for level in ("-O0", "-O2"):
            for name in ("adler32", "compress", "uncompr"):
                obj = tmp / f"{arch}{level}{name}.o"
                assert run("clang", "-arch", arch, level, "-I", zlib, "-c", zlib / f"{name}.c", "-o", obj).returncode == 0
                work += [(obj, f["address"]) for f in json.loads(run(CLI, obj).stdout)["functions"]]

    def one(item):
        path, address = item
        with_view, without = (run(CLI, path, option, address).stdout for option in ("--readable", "--function"))
        body = json.loads(with_view)["bestEffort"]
        start = with_view.index('"readable":')
        _, end = json.JSONDecoder().raw_decode(with_view, start + len('"readable":'))
        rest = with_view[:start] + with_view[end:]
        assert without in (rest.replace(",,", ",", 1), rest.replace("{,", "{", 1), rest.replace(",}", "}", 1)), (path, address)
        assert '"readable"' not in without
        if body["status"] == "available":
            check(body)
        else:
            assert body["readable"]["status"] == "unavailable"
        return body["status"] == "available"
    with ThreadPoolExecutor(6) as pool:
        total = sum(pool.map(one, work))
    assert total >= 20, total
    bad = run(CLI, work[0][0], "--readable", "12")
    assert bad.returncode == 2 and "--readable needs a start address" in bad.stderr
    return total


def main():
    with tempfile.TemporaryDirectory(prefix="ghost-readable-rules-") as folder:
        tmp = Path(folder)
        build(tmp)
        count = rules(tmp)
        jumps(tmp)
        tried, changed = fuzz(tmp, *map(int, sys.argv[1:3]))
        real = bodies(tmp)
    print(f"PASS readable view: {count} line rules, jumps and labels, {tried} random expressions ({changed} shortened) equal as C, "
          f"evidence links on {real} functions")


if __name__ == "__main__":
    main()
