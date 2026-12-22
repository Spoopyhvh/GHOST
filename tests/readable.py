"""Rules of the readable view, and the links from its lines to the evidence.

The pass is compiled on its own, so that lines can be given to it directly,
including forms that the engine does not print yet.
"""
from collections import Counter
import json
import os
from pathlib import Path
import random
import re
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

from readable_cli import CLI, original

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
    "x0 = x1 - 168ull + 40ull;": "x0 = x1 - 128;",
    "x0 = (x1 - 8ull) - 8ull;": "x0 = x1 - 16;",
    "x0 = (x1 + 8ull) - 8ull;": "x0 = x1;",
    "x0 = (x1 + 18446744073709551615ull) + 3ull;": "x0 = x1 + 2;",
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


def view(tmp, lines, reads=True):
    """Lines are text, or (text, confidence, ir) with more fields after that.

    With `reads`, a line of an unknown kind follows, which may read every name,
    so that no value moves or goes away.
    """
    rows = [{"text": n, "ir": "variable", "address": "0x0", "confidence": "modeled"} for n in NAMES]
    for i, line in enumerate([*lines, *([("new form", "modeled", "new.kind")] if reads else [])]):
        text, confidence, ir, *more = line if isinstance(line, tuple) else (line, "modeled", "copy.u64")
        rows.append({"text": text, "ir": ir, "address": hex(4 * i), "confidence": confidence, **({"why": f"why {i}"} if confidence == "unverified" else {}), **(more[0] if more else {})})
    body = {"bestEffort": {"status": "available", "lines": rows}}
    done = run(tmp / "readable", input=json.dumps(body))
    assert done.returncode == 0 and not done.stderr, done.stderr[:2000]
    out = json.loads(done.stdout)["bestEffort"]
    assert out["lines"] == rows
    check(out)
    shown = [l for l in out["readable"]["lines"] if l["from"][0] >= len(NAMES)]
    if reads:
        assert shown.pop()["text"] == "new form"
    return shown, out["readable"]


ORDER = ["modeled", "inferred", "unverified"]


def loads(text):
    return re.findall(r"\*\((\w+) \*\)", re.sub(r"/\*.*?\*/", "", text))


def check(body):
    """What must hold for every body."""
    rows, shown = body["lines"], body["readable"]
    assert shown["status"] == "available", shown
    hidden = {h["line"]: h["reason"] for h in shown["hidden"]}
    linked = Counter(n for l in shown["lines"] for n in l["from"])
    assert set(hidden) | set(linked) == set(range(len(rows))) and not set(hidden) & set(linked), "a line is lost"
    assert len(hidden) == len(shown["hidden"])
    first = [l["from"][0] for l in shown["lines"]]
    assert first == sorted(set(first)), "lines changed places"
    code = " ".join(re.sub(r"/\*.*?\*/", "", l["text"]) for l in shown["lines"] if rows[l["from"][0]]["ir"] != "variable")
    words = set(re.findall(r"\w+", code))
    # Only a copy or a constant may appear in more than one place.
    for n, times in linked.items():
        assert times == 1 or re.fullmatch(r" *\w+ = [^*]*;", rows[n]["text"]) and "__" not in rows[n]["text"], rows[n]
    saved = {}
    for n, reason in hidden.items():
        row, text = rows[n], rows[n]["text"].strip()
        assert row["confidence"] != "unverified", row
        if reason in ("The next line is where this jump goes.", "No jump goes to this label."):
            assert row["confidence"] == "modeled" and row["ir"] in ("label", "jump"), row
        elif reason == "No shown line uses this name.":
            assert row["ir"] == "variable" and re.match(r"\w+ (\w+)", text)[1] not in words, row
        elif match := re.fullmatch(r"(Saves|Gives) (\w+) (for the caller|back to the caller)\.", reason):
            kind, name = match[1], match[2]
            bare = re.sub(r" ?/\*.*?\*/", "", text)
            assert re.fullmatch(rf"\*\(uint64_t \*\)\(.*\) = {name};" if kind == "Saves" else rf"{name} = \*\(uint64_t \*\)\(.*\);", bare), row
            assert kind == "Saves" or row["stack"]["value"] == "in_" + name, row
            saved.setdefault((name, row["stack"]["slot"]), []).append(kind)
        elif reason == "Sets a stack address that no shown line reads.":
            assert "stackOffset" in row and not loads(text) and "__" not in text, row
        else:
            assert reason == "No later line reads this value." and not loads(text) and "__" not in text, (row, reason)
    for (name, slot), kinds in saved.items():
        assert kinds.count("Saves") == 1 and "Gives" in kinds, (name, slot)
        others = [n for n, r in enumerate(rows) if r.get("stack", {}).get("slot") == slot and n not in hidden]
        assert not others, "a folded save is used elsewhere"
    names = shown["names"]
    assert all(n["shown"] in words for n in names)
    for l in shown["lines"]:
        sources = [rows[n] for n in l["from"]]
        main = sources[0]
        assert l["confidence"] == max((s["confidence"] for s in sources), key=ORDER.index), l
        assert l["address"] == main["address"]
        assert l.get("why", "") == " ".join(dict.fromkeys(s["why"] for s in sources if "why" in s)), l
        for n in names:
            if re.search(rf"\b{n['shown']}\b", l["text"]):
                match = re.search(r"in_r?sp(?: ([+-]) (\d+))?", n["original"])
                slot = int((match[1] or "+") + (match[2] or "0"))
                assert any(s.get("stack", {}).get("slot") == slot and 8 * s["stack"]["bytes"] == int(re.search(r"\d+", n["type"])[0]) for s in sources), (l, n)
        # The same loads, stores and unmodeled operations as in the original lines.
        plain = original(l["text"], names, "entry")
        assert sorted(loads(plain)) == sorted(t for s in sources for t in loads(s["text"])), (l, sources)
        old, new = (Counter(re.findall(r"\b(?:__|raise_)\w+|\bmemcpy\(&|\bmemcpy\(\(void", re.sub(r"/\*.*?\*/", "", t))) for t in
                    (" ".join(s["text"] for s in sources), l["text"]))
        if "call" in main and "__call" not in l["text"]:
            old -= Counter({"__call": 1})
            new -= Counter(re.findall(r"\b__\w+(?=\()", l["text"]))
            assert re.search(r"imported (\S+)", main["text"]) or "sub_" in l["text"]
        assert old == new or "call" in main and not old - new, (l, sources)
        comments = lambda t: re.findall(r"/\*.*?\*/", t)
        if "call" in main:
            assert comments(l["text"])[:-1] == comments(main["text"])[:-1], (l, main)
            for note in ("possible further arguments", "stack arguments may be missing", "does not return", "convention unknown"):
                assert (note in l["text"]) == (note in main["text"]), (l, main)
            assert "effects unknown" in l["text"] or "does not return" in l["text"] or l["text"] == main["text"]
        else:
            assert comments(l["text"]) == comments(main["text"]), (l, main)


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


def values(tmp):
    """When a value moves to its reader, and when it does not."""
    global NAMES
    m, un = "modeled", "unverified"
    call = lambda text, kept=(), results=(), note="", **more: (text + " /* bl #0x10; " + (f"imported {more['import']}; " if more.get("import") else "") + "target effects unresolved, x convention inferred: other registers a call may change, flags and memory are unknown after this" + note + " */",
        un, "unknown.call", {"call": {"import": None, "kept": list(kept), "unknownResults": list(results), "returns": "not known", **more}})
    slot = lambda text, at, size=8, **more: (text, m, "memory.store" if text.startswith("*") else "memory.load", {"stack": {"slot": at, "bytes": size, **more}})
    def texts(*lines):
        return [l["text"] for l in view(tmp, lines, False)[0]]
    def same(*lines):
        assert texts(*lines) == [l if isinstance(l, str) else l[0] for l in lines], texts(*lines)
    helper = lambda text: (text, un, "unknown.intrinsic")
    # Copies, comparisons and single uses.
    assert texts("cmp_l = (uint32_t)(x0);", "cmp_r = 5u;", "if ((uint32_t)(cmp_l) == (uint32_t)(cmp_r)) goto block_1;", "return x1;", ("block_1:", m, "label"), "return x0;") == [
        "if ((uint32_t)x0 == 5) goto block_1;", "return x1;", "block_1:", "return x0;"]
    assert texts("x8 = x0 + 1;", "return x8;") == ["return x0 + 1;"]
    assert texts("x8 = x0;", "x1 = x8 + x1;", "return x8 + x1;") == ["return x0 + (x0 + x1);"]
    assert texts("x8 = *(uint8_t *)(x0);", "return x8;") == ["return *(uint8_t *)x0;"]
    assert texts("x8 = (uint32_t)(x0);", "*(uint64_t *)(x1) = x8;") == ["*(uint64_t *)x1 = (uint32_t)x0;"]
    assert texts("x0 = (uint32_t)(x0) + 1;", "x0 = x0 << 3;", "return x0;") == ["return (uint64_t)((uint32_t)x0 + 1) << 3;"]
    same("x0 = x0 + 1;", "return x0 * x0;")
    # Not when an input changes first, on any path.
    same("x8 = x0;", "x0 = x1 + 1;", "return x8 ^ x0 ^ x0;")
    same("x8 = x0;", ("block_1:", m, "label"), "*(uint8_t *)x8 = 1;", "x0 = x0 + 1;", "if (x0 != 9) goto block_1;", "return x0;")
    # Not when another value may arrive too.
    same("x8 = 1;", "if (x0 == 0) goto block_1;", "x8 = x1;", ("block_1:", m, "label"), "return x8;")
    # Loads do not pass stores, calls, unmodeled operations or other loads.
    for between in ("*(uint8_t *)x1 = 0;", helper("__dmb();"), helper("cmp_l = __ldr(x1); /* ldr */")):
        same("x8 = *(uint64_t *)x0;", between, "return x8;")
    assert texts("x8 = *(uint64_t *)x0;", "x1 = *(uint64_t *)x1;", "return x1 + x8;") == ["x8 = *(uint64_t *)x0;", "return *(uint64_t *)x1 + x8;"]
    assert texts("x8 = *(uint64_t *)x0;", "x1 = *(uint64_t *)x1;", "return x8 + x1;") == ["return *(uint64_t *)x0 + *(uint64_t *)x1;"]
    assert texts("x8 = x0 + 1;", helper("__dmb();"), "return x8;") == ["__dmb();", "return x0 + 1;"]
    # A load is neither repeated nor made conditional.
    same("x8 = *(uint64_t *)x0;", "return x8 * x8;")
    same("x8 = *(uint64_t *)x0;", "return x1 == 0 ? x8 : 0;")
    same("x8 = *(uint64_t *)x0;", "if (x1 == 0) goto block_1;", "return x8;", ("block_1:", m, "label"), "return x1;")
    same("x8 = *(uint64_t *)x0;", "if (x1 == 0) raise_divide_error();", "return x8;")
    # Arguments of unmodeled operations stay, and so does what a clobber may read.
    same("x8 = x0;", helper("x1 = __crc(x8); /* crc */"), "return x1;")
    same("x8 = x0;", ("__crc32b(); /* all unknown */", un, "unknown.clobber"), "return x0;")
    same("x8 = x0;", ("memcpy(&xmm0, (void *)(x8), 16);", m, "memory.load"), "return x0;")
    # Calls: marks stay, kept registers live on, others do not.
    lines, _ = view(tmp, ["x0 = x1 + 1;", call("x0 = __call(x0 /* likely */);", (), ["x0"]), "return x0;"], False)
    assert [l["text"] for l in lines] == ["x0 = sub_10(x1 + 1 /* likely */); /* effects unknown */", "return x0;"] and lines[0]["from"] == [len(NAMES) + 1, len(NAMES)]
    named = call("x0 = __call(x0 /* possible */);", (), ["x0"], **{"import": "_strlen"})
    assert texts(named, "return x0;")[0].startswith("x0 = strlen(x0 /* possible */);")
    odd = call("x0 = __call(x0 /* possible */);", (), ["x0"], **{"import": "_operator new(int)"})
    assert texts(odd, "return x0;")[0].startswith("x0 = __call(x0 /* possible */); /* bl #0x10")
    assert texts("x8 = x1;", call("x0 = __call();", ["x1"], ["x0"]), "return x8 + x0;")[-1] == "return x8 + x0;" # x8 is not said to be kept
    assert texts("x8 = x1;", call("x0 = __call();", ["x1", "x8"], ["x0"]), "return x8 + x0;")[-1] == "return x1 + x0;"
    assert texts("x8 = x1;", call("x0 = __call();", ["x8"], ["x0"]), "return x8 + x0;")[0] == "x8 = x1;"
    # A signed value fills its register, and the argument says so.
    assert texts("x0 = (uint64_t)((int32_t)(x1));", call("__call(x0 /* likely */);"))[0].startswith("sub_10((uint64_t)(int32_t)x1 /*")
    assert texts("x0 = (uint32_t)(x1);", call("__call(x0 /* likely */);"))[0].startswith("sub_10((uint32_t)x1 /*")
    # A register that is read after a call, although the call does not name it.
    assert texts("x8 = x1;", "*(uint8_t *)x0 = x8;", call("__call();", ["x1"]), "return x8;")[0] == "x8 = x1;"
    noted = call("__call(x0 /* likely */);", note="; possible further arguments: x3 unchanged since entry; stack arguments may be missing")
    assert texts(noted) == ["sub_10(x0 /* likely */); /* effects unknown; possible further arguments: x3 unchanged since entry; stack arguments may be missing */"]
    same("x8 = x0;", "if (x8 == __cond_a(x8)) goto block_1;", "return x1;", ("block_1:", m, "label"), "return x0;")
    # A block that an indirect jump may reach.
    jump = ("__jump(); /* any block may be next */", un, "leave.jump")
    same(jump, ("block_2:", m, "label"), "x8 = x0;", ("block_1:", m, "label"), "return x8;")
    same("x8 = x0;", "if (x1 == 0) goto block_1;", ("__jump(); /* any block may be next */", un, "leave.jump"), ("block_1:", m, "label"), "return x8;")
    assert "block_1:" in texts(("__jump(); /* any block may be next */", un, "leave.jump"), ("block_1:", m, "label"), "return x0;")
    # Nesting.
    same("x8 = x0 + 1;", ("while (1) {", m, "loop"), "  if (x0 > 9) break;", "  x0 = x0 + x8;", ("}", m, "loop"), "return x0;")
    assert texts("x8 = 1;", ("if (x0 == 0) {", m, "branch"), "  x0 = x8;", ("} else {", m, "branch"), "  x0 = x0 + x8;", ("}", m, "branch"), "return x0;") == [
        "if (x0 == 0) {", "  x0 = 1;", "} else {", "  x0 = x0 + 1;", "}", "return x0;"]
    same("x8 = 1;", ("if (x0 == 0) {", m, "branch"), "  x8 = x1;", ("}", m, "branch"), "return x8;")
    # Stack slots, unless another access overlaps.
    NAMES, kept = [*NAMES, "uint64_t sp = in_sp;", "uint64_t x19 = in_x19;"], NAMES
    try:
        lines, shown = view(tmp, [slot("*(uint64_t *)(sp - 8) = x0;", -8), helper("__dmb();"), slot("x8 = *(uint64_t *)(sp - 8);", -8), "return x8;"], False)
        assert [l["text"] for l in lines] == ["var_8 = x0;", "__dmb();", "return var_8;"]
        assert shown["names"] == [{"shown": "var_8", "type": "uint64_t", "original": "*(uint64_t *)(in_sp - 8)"}]
        assert texts(slot("*(uint64_t *)(sp - 8) = x0;", -8), slot("*(uint32_t *)(sp - 4) = x0;", -4, 4)) == ["*(uint64_t *)(sp - 8) = x0;", "*(uint32_t *)(sp - 4) = x0;"]
        assert texts(slot("*(uint64_t *)(sp + 8) = x0;", 8), "return x0;")[0] == "caller_8 = x0;"
        save, back = slot("*(uint64_t *)(sp - 16) = x19;", -16), slot("x19 = *(uint64_t *)(sp - 16);", -16, value="in_x19")
        assert texts(save, "x19 = x0;", helper("__use(x19);"), back, "return x1;") == ["x19 = x0;", "__use(x19);", "return x1;"]
        # Moves of the stack pointer go together, unless something reads it.
        move = lambda text: (text, m, "add.u64", {"stackOffset": -8})
        assert texts(move("sp = sp - 8;"), move("sp = sp + 8;"), "return x1;") == ["return x1;"]
        assert texts(move("sp = sp - 8;"), helper("__use(sp);"), move("sp = sp + 8;"), "return x1;") == ["sp = sp - 8;", "__use(sp);", "return x1;"]
        # Not a save: the value is used, or changed first, or came from elsewhere.
        for lines in ([save, "x19 = x0;", helper("__use(x19);"), back, "return x19;"],
                      ["x19 = x0;", save, helper("__use(x19);"), back, "return x1;"],
                      [save, helper("__use(x19);"), slot("x19 = *(uint64_t *)(sp - 16);", -16), "return x1;"],
                      [save, helper("__use(x19);"), slot("x8 = *(uint64_t *)(sp - 16);", -16), helper("__use(x8);"), back, "return x1;"],
                      ["if (x0 == 0) goto block_1;", "x19 = x0;", ("block_1:", m, "label"), save, helper("__use(x19);"), back, "return x1;"],
                      [save, helper("__use(x19);"), "return x1;"]):
            assert "var_10 = x19;" in texts(*lines), texts(*lines)
    finally:
        NAMES = kept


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
    forms = [("*(uint64_t *)(x0) = {};", "x = {};"), ("*(uint8_t *)(x0) = {};", "m8 = {};"), ("*(uint32_t *)(x0) = {};", "m32 = {};"), ("return {};", "x = {};")]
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
        values(tmp)
        tried, changed = fuzz(tmp, *map(int, sys.argv[1:3]))
        real = bodies(tmp)
    print(f"PASS readable view: {count} line rules, jumps, labels and moved values, {tried} random expressions ({changed} shortened) equal as C, "
          f"evidence links on {real} functions")


if __name__ == "__main__":
    main()
