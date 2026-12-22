"""The readable lines behave like the original best-effort lines.

Each function is compiled twice, from its original and from its readable lines,
and both run on the same inputs. Calls and operations GHOST does not model are
recorded stand-ins: they note their arguments, return a value that depends on
them, change all memory and, as the engine states, every register that a call
does not keep. The two runs must record the same loads, stores and stand-ins in
the same order and return the same value.

Functions without stand-ins also run against machine code: best_effort_*.py
with GHOST_TEST_CLI=tests/readable_cli.py.

Arguments, if any, are further programs to check in full.
"""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import random
import re
import subprocess
import sys
import tempfile

from readable_cli import CLI, original, shorten

ROOT = Path(__file__).resolve().parents[1]
ZLIB = ROOT / "tests/corpus/zlib-1.3.1"
ROUNDS = 300
RANDOM = os.environ.get("GHOST_READABLE_RANDOM")  # "count,seed"
SOURCE = r"""
#include <stdlib.h>
#include <string.h>
struct node { struct node *next; int key; double weight; };
extern int outside(int, void *);
int count(struct node *p, int k) { int c = 0; for (; p; p = p->next) if (p->key == k || p->weight > 1.5) c++; return c; }
char *join(const char *a, const char *b) { size_t n = strlen(a), m = strlen(b); char *r = malloc(n + m + 1); if (!r) return 0; memcpy(r, a, n); memcpy(r + n, b, m + 1); return r; }
int pick(int c, double d) { switch (c) { case 1: return d > 0; case 2: return 7; case 3: return (int)d; case 4: return outside(c, 0); case 5: return 9; } for (int i = 0; i < c; i++) if (i * d > 100.0) return i; return -1; }
long nested(int *a, int n) { long s = 0; for (int i = 0; i < n; i++) { for (int j = i; j < n; j++) { if (a[j] < 0) continue; if (a[j] > 99) break; s += outside(a[j], a) >> 3; } if (s < -5) return s; } return s; }
short narrow(signed char *a, short *b, unsigned char c) { short r = 0; do { r += (short)(*a++ * 3 - *b++); outside(r, a); } while (--c); return r >> 2; }
unsigned long divide(long a, long b, unsigned *r) { if (outside((int)a, r)) return (unsigned long)(a / b); *r = (unsigned)a % (unsigned)b; return (unsigned long)a / (unsigned long)b; }
"""
PRELUDE = r"""
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <setjmp.h>
#include <tuple>
#include <unordered_map>
#include <vector>
typedef uint64_t u64; typedef unsigned __int128 uint128_t; typedef __int128 int128_t;
typedef uint128_t vector_t; typedef u64 flags_t;
static u64 mix(u64 x) { x ^= x >> 30; x *= 0xbf58476d1ce4e5b9ull; x ^= x >> 27; x *= 0x94d049bb133111ebull; return x ^ (x >> 31); }
static u64 seed, epoch, ticks; static std::vector<u64> trace; static jmp_buf out; static bool stopped;
static std::unordered_map<u64, uint8_t> memory;
static bool quiet; static unsigned long hits, places; static uint8_t *hit;
/* Values that branches often test for are common. */
static u64 pickValue(u64 h) { static const u64 few[] = {0, 0, 1, 2, 3, 5, 8, 16, 0x7f, 0x80, 0xff, 0x7fffffff, 0x80000000, 0xffffffff, ~0ull, 1ull << 63}; return h % 3 ? few[(h >> 8) % 16] : h % 2 ? mix(h) : mix(h) % 100; }
static void note(u64 v) { trace.push_back(v); if (trace.size() > EVENTS) { stopped = true; longjmp(out, 1); } }
static void tick() { if (++ticks > 3000) { stopped = true; longjmp(out, 1); } }
static uint8_t byteAt(u64 a) { auto i = memory.find(a); if (i != memory.end()) return i->second; return (uint8_t)(pickValue(mix(seed ^ mix(epoch) ^ (a & ~7ull))) >> (8 * (a & 7))); }
/* Loads happen where they are written. The view reads a line from left to
   right, and the right side of an assignment before the left one. */
template <class T> struct pointer {
  u64 a;
  explicit pointer(u64 a) : a(a) {}
  T operator*() const { T v = 0; for (unsigned i = 0; i < sizeof(T); i++) v |= (T)((T)byteAt(a + i) << (8 * i)); note(1); note(a); note(sizeof(T)); return v; }
};
template <class T> static void store(u64 a, T v) { note(2); note(a); note(sizeof(T)); note((u64)v); if constexpr (sizeof(T) == 16) note((u64)(v >> 64)); for (unsigned i = 0; i < sizeof(T); i++) memory[a + i] = (uint8_t)((uint128_t)v >> (8 * i)); }
static u64 number(const char *s) { u64 h = 7; while (*s) h = mix(h + (uint8_t)*s++); return h; }
static u64 number(uint128_t v) { return (u64)v ^ mix((u64)(v >> 64)); }
template <class... A> static u64 standin(const char *name, A... a) { u64 h = number(name); note(3); note(h); ((note(number(a)), h = mix(h ^ number(a))), ...); note(sizeof...(a)); epoch++; memory.clear(); return pickValue(mix(h ^ epoch)); }
static u64 change(const char *name) { return pickValue(mix(number(name) ^ mix(epoch))); }
[[noreturn]] static void leave(u64 how) { note(4); note(how); longjmp(out, 1); }
static void raise_divide_error() { leave(99); }
static u64 entry(const char *name) { return pickValue(mix(seed ^ number(name))); }
typedef u64 body(void);
static std::vector<u64> perform(body *f, u64 s) { seed = s; epoch = ticks = 0; stopped = false; trace.clear(); memory.clear(); if (!setjmp(out)) { u64 r = f(); note(5); note(r); } return trace; }
static int check(const char *name, body *a, body *b, uint8_t *seen, unsigned count) {
  unsigned long ended = 0;
  for (u64 round = 1; round <= ROUNDS; round++) {
    const u64 s = mix(round); hit = seen;
    auto x = perform(a, s); const bool cut = stopped; auto y = perform(b, s); const bool also = stopped;
    /* Only a run that was cut off may be shorter, and must agree up to there. */
    const size_t n = x.size() < y.size() ? x.size() : y.size();
    const bool same = !memcmp(x.data(), y.data(), n * 8) && (x.size() == y.size() || (x.size() < y.size() ? cut : also));
    ended += !cut && !also;
    if (!same) { size_t i = 0; while (i < n && x[i] == y[i]) i++; printf("MISMATCH %s round %llu event %zu of %zu and %zu\n", name, round, i, x.size(), y.size()); return 1; }
  }
  unsigned lines = 0; for (unsigned i = 0; i < count; i++) lines += seen[i];
  printf("ok %s %lu %u %u\n", name, ended, lines, count);
  return 0;
}
"""


def run(*args, timeout=100, **more):
    return subprocess.run([str(a) for a in args], capture_output=True, text=True, timeout=timeout, **more)


def statements(lines, rows, count, names=(), without=()):
    """One version of a function as C++. `count` marks the lines that ran.

    `names` are the stack slots that the lines name. `without` are the saves of
    registers that the readable lines leave out, which readable.py checks.
    """
    code, variables = [], []
    for number, line in enumerate(lines):
        source = rows[line["from"][0]]
        if line["from"][0] in without:
            continue
        text = original(re.sub(r"/\*.*?\*/", "", line["text"]).strip(), names, 'entry("sp")')
        if source["ir"] == "unknown.call" and "__call" not in text:
            text = re.sub(r"^((?:.* = )?)\w+\(", r"\1__call(", text)
        if source["ir"] == "variable":
            kind, name = re.fullmatch(r"(\w+) (\w+)(?: = in_\w+)?;", text).groups()
            variables.append(name)
            code.append(f'{kind} {name} = entry("{name.replace("rsp", "sp")}");')
            continue
        if not text and source["ir"] == "unreached":
            continue
        # Full vectors must use the same simulated memory as scalar accesses.
        if text.startswith("memcpy("):
            load = re.fullmatch(r"memcpy\(&(\w+), \(void \*\)\((.*)\), 16\);", text)
            store = re.fullmatch(r"memcpy\(\(void \*\)\((.*)\), &(\w+), 16\);", text)
            assert load or store, text
            text = (f"{load[1]} = *pointer<vector_t>({load[2]});" if load else
                    f"*pointer<vector_t>({store[1]}) = {store[2]};")
        text = re.sub(r"\*\((u?int\d+_t) \*\)", r"*(pointer<\1>)", text)
        if store := re.match(r"\*\(?pointer<(\w+)>\)?", text):
            place, value = text[store.end():-1].split(" = ", 1)
            text = f"{{ const {store[1]} value = {value}; store<{store[1]}>({place}, value); }}"
        text = re.sub(r"^\((\w+(?:, \w+)+)\) = ", r"std::tie(\1) = ", text)
        many = text.startswith("std::tie")
        if many:
            targets = re.match(r"std::tie\((.*?)\)", text)[1].split(", ")
            call = text[text.index(" = ") + 3:].rstrip(";")
            text = f"{targets[0]} = {call}; " + " ".join(f'{t} = change("{t}*");' for t in targets[1:])
        text = re.sub(r"\b__unrelocated\b", '"unrelocated"', text)
        # An indirect call is __call_indirect(target)(arguments).
        text = re.sub(r"\b(__\w+\([^()]+)\)\(\s*\)", r"\1)", text)
        text = re.sub(r"\b(__\w+\([^()]+)\)\(", r"\1, ", text)
        text = re.sub(r"\b(__\w+)\(\)", r'standin("\1")', text)
        text = re.sub(r"\b(__\w+)\(", r'standin("\1", ', text)
        text = re.sub(r"\bgoto (\w+);", r"{ tick(); goto \1; }", text)
        if text in ("do {", "while (1) {"):
            text += " tick();"
        # Registers that are unknown after this line get other values here.
        if source["ir"] in ("unknown.clobber", "unknown.call") and not source.get("call", {}).get("tail"):
            detail = source.get("call", {})
            named = set(detail.get("unknownResults", [])) | set(detail.get("kept", []))
            text += " " + " ".join(f'{v} = change("{v}");' for v in variables if v not in named)
            if detail.get("returns", "").startswith("never"):
                text += " leave(1);"
        if source["ir"].startswith("leave.") or source["ir"] == "unresolved":
            text += " leave(2);"
        if re.fullmatch(r"return ?;.*", text):  # the value is described in a comment
            text = "leave(2);"
        elif text.startswith("return "):
            text = f"return (u64)({text[7:-1]});"
        if re.fullmatch(r"block_\d+:", text):
            text += ";"
        elif count and not text.startswith("}"):
            text = f"hit[{number}] = 1; " + text
        code.append(text)
    # Jumps may not cross an initialization in C++.
    declared = [re.sub(r"^(\w+) (\w+) = .*", r"\1 \2;", c) for c in code[:len(variables)]]
    return "\n  ".join(declared + [re.sub(r"^\w+ ", "", c) for c in code[:len(variables)]] + code[len(variables):] + ["leave(3);"])


def random_body(r):
    """Lines that follow the engine's rules but not a compiler's habits."""
    pointer, names = "sp", ["x0", "x1", "x2", "x8", "x9", "x19", "cmp_l", "cmp_r"]
    rows, blocks = [], r.randrange(1, 7)
    unnamed = r.random() < 0.15  # break the rule that a call names what is read after it

    def add(text, ir="copy.u64", trust="modeled", **more):
        rows.append({"text": text, "ir": ir, "address": hex(4 * len(rows)), "confidence": trust, **({"why": "w"} if trust == "unverified" else {}), **more})

    def leaf():
        return r.choice([*names, *names, f"{r.choice([0, 1, 2, 7, 255, 4096])}ull"])

    def value():
        a, b, u = leaf(), leaf(), r.choice(["uint32_t", "uint64_t"])
        return r.choice([a, a, f"({u})({a})", f"(uint32_t)((uint32_t)({a}) + (uint32_t)({b}))", f"{a} {r.choice('+-*^&|')} {b}", f"({u})({a}) >> {r.randrange(32)}",
                         f"({u})({a}) < ({u})({b}) ? {leaf()} : {b}", f"*({u} *)({a} + {8 * r.randrange(3)})", f"(uint64_t)((uint8_t)({a}))"])

    def slot(load):
        at, size = r.choice([(-8, 8), (-16, 8), (-24, 8), (-24, 4), (-32, 4), (-28, 4)] if mixed else [(-8, 8), (-16, 8), (-24, 4), (-28, 4)])
        place = f"*(uint{8 * size}_t *)({pointer} + {at + frame})"
        more = {"stack": {"slot": at, "bytes": size}}
        name = r.choice(names)
        if load:
            add(f"{name} = {place};", "memory.load", **more)
        else:
            add(f"{place} = {leaf()};", "memory.store", **more)

    def step():
        kind = r.randrange(16)
        if kind <= 6:
            add(f"{r.choice(names)} = {value()};")
        elif kind == 7:
            add(f"*({r.choice(['uint8_t', 'uint32_t', 'uint64_t'])} *)({r.choice(names)} + 8) = {value()};", "memory.store")
        elif kind <= 11 and not clobbers:
            slot(kind % 2)
        elif kind == 12:
            add(f"{r.choice(names)} = __mystery({leaf()}, {leaf()}); /* mystery */", "unknown.intrinsic", "unverified")
        elif kind == 13:
            kept = [n for n in names if n[0] == "x" and r.random() < 0.4]
            results = [n for n in names if n not in kept and not (unnamed and r.random() < 0.3)]
            left = f"({', '.join(results)})" if len(results) > 1 else results[0] if results else ""
            marks = ", ".join(f"{n} /* {r.choice(['likely', 'possible'])} */" for n in names[:r.randrange(4)])
            add(f"{left}{' = ' if left else ''}__call({marks}); /* bl #0x40; target effects unresolved, x */", "unknown.call", "unverified",
                call={"import": None, "kept": [*kept, pointer], "unknownResults": results, "returns": "not known"})
        elif kind == 14 and clobbers:
            add("__clobber(); /* all unknown */", "unknown.clobber", "unverified")
        elif kind == 15:
            add(f"if ({leaf()} == 0ull) raise_divide_error();", "divide.check")
        else:
            add(f"cmp_l = (uint32_t)({leaf()});")
            add(f"cmp_r = (uint32_t)({leaf()});")

    def test():
        return r.choice([f"(uint32_t)(cmp_l) {r.choice(['==', '<', '!='])} (uint32_t)(cmp_r)", f"{leaf()} != {leaf()}", "((uint32_t)(cmp_l) ^ 2147483648u) < ((uint32_t)(cmp_r) ^ 2147483648u)"])

    def nested(depth):
        for _ in range(r.randrange(1, 4)):
            kind = r.randrange(5) if depth else 9
            if kind == 0:
                add(f"if ({test()}) {{", "branch")
                nested(depth - 1)
                if r.random() < 0.5:
                    add("} else {", "branch")
                    nested(depth - 1)
                add("}", "branch")
            elif kind == 1:
                add("do {", "loop")
                nested(depth - 1)
                add(f"}} while ({test()});", "loop")
            elif kind == 2:
                add("while (1) {", "loop")
                nested(depth - 1)
                add(f"if ({test()}) break;", "branch")
                nested(depth - 1)
                add("}", "loop")
            else:
                step()

    # After a clobber the stack pointer is unknown, and the engine names no slot.
    mixed, frame, clobbers = r.random() < 0.3, 32, r.random() < 0.25
    save = not clobbers and r.random() < 0.5
    for n in [*names, pointer, "x20"]:
        add(f"uint64_t {n} = in_{n};", "variable")
    add(f"{pointer} = {pointer} - {frame};", "sub.u64", stackOffset=-frame)
    if save:
        add(f"*(uint64_t *)({pointer} - 8) = x20;", "memory.store", stack={"slot": -40, "bytes": 8})
        add("x20 = x0;")
        names.append("x20")

    def end():
        if save:
            add(f"x20 = *(uint64_t *)({pointer} - 8);", "memory.load", "inferred", stack={"slot": -40, "bytes": 8, "value": "in_x20", "confidence": "inferred"})
        add(f"{pointer} = {pointer} + {frame};", "add.u64", stackOffset=0)
        add(f"return {r.choice([n for n in names if n != 'x20'])};", "return.u64")

    if r.random() < 0.4:
        nested(3)
        end()
        return rows
    for b in range(blocks):
        add(f"block_{b}:", "label")
        for _ in range(r.randrange(0, 7)):
            step()
        kind = r.randrange(6)
        if kind <= 2:
            add(f"if ({test()}) goto block_{r.randrange(blocks)};", "branch")
        if kind == 5 and b + 1 < blocks and r.random() < 0.3:
            add("__jump(); /* any block may be next */", "leave.jump", "unverified")
        elif kind == 4 or b + 1 == blocks:
            end()
        else:
            add(f"goto block_{r.randrange(blocks) if kind == 3 else b + 1};", "jump")
    return rows


def random_bodies(tmp, count, seed):
    """Pairs of random lines and their readable form, from the pass itself."""
    import readable
    readable.build(tmp)
    r = random.Random(seed)

    def one(rows):
        out = json.loads(run(tmp / "readable", input=json.dumps({"bestEffort": {"status": "available", "lines": rows}})).stdout)["bestEffort"]
        readable.check(out)
        return out["readable"]
    bodies = [random_body(r) for _ in range(count)]
    with ThreadPoolExecutor(6) as pool:
        views = list(pool.map(one, bodies))
    return [{"address": f"random-{seed}-{i}", "semantic": {"bestEffort": {"lines": b}}} for i, b in enumerate(bodies)], views


def program(tmp, name, path, arch, budget="65536"):
    """Checks every best-effort body of one file."""
    common = [str(CLI), str(path), arch, "0", budget]
    result = run(*common, "--best-effort")
    assert result.returncode == 0, result.stderr[:2000]
    report = json.loads(result.stdout)
    work = [f for f in report["functions"] if f["semantic"].get("bestEffort", {}).get("status") == "available"]
    with ThreadPoolExecutor(6) as pool:
        views = list(pool.map(lambda f: shorten(common, f), work))
    return compare(tmp, name, work, views)


def compare(tmp, name, work, views, rounds=ROUNDS, events=20000):
    totals = dict.fromkeys(("functions", "runs", "before", "after", "goto before", "goto after", "ended", "ran", "lines"), 0)
    failures = []

    def part(k):
        chunk = [(i, f, v) for i, (f, v) in enumerate(zip(work, views)) if i % 8 == k]
        source, calls = [f"#define ROUNDS {rounds}\n#define EVENTS {events}", PRELUDE], []
        for i, f, v in chunk:
            rows = f["semantic"]["bestEffort"]["lines"]
            before = [{"text": r["text"], "from": [n]} for n, r in enumerate(rows)]
            saves = {h["line"] for h in v["hidden"] if h["reason"].endswith(("for the caller.", "back to the caller."))}
            source += [f"static u64 a{i}() {{\n  {statements(before, rows, True, (), saves)}\n}}",
                       f"static u64 b{i}() {{\n  {statements(v['lines'], rows, False, v['names'])}\n}}",
                       f"static uint8_t h{i}[{len(rows)}];"]
            calls.append(f'  bad += check("{f["address"]}", a{i}, b{i}, h{i}, {len(rows)});')
        file, exe = tmp / f"{name}-{k}.cpp", tmp / f"{name}-{k}"
        file.write_text("\n".join(source) + "\nint main() {\n  int bad = 0;\n" + "\n".join(calls) + "\n  return bad != 0;\n}\n")
        made = run("clang++", "-std=c++20", "-O0", "-fwrapv", "-w", "-ferror-limit=5", file, "-o", exe)
        assert made.returncode == 0, made.stderr[:3000]
        return run(exe, timeout=300).stdout

    with ThreadPoolExecutor(6) as pool:
        output = "".join(pool.map(part, range(8)))
    for line in output.splitlines():
        if line.startswith("ok "):
            _, _, ended, ran, _ = line.split()
            totals["ended"] += int(ended)
            totals["ran"] += int(ran)
        else:
            failures.append(f"{name}: {line}")
    assert output.count("ok ") + len(failures) == len(work), (name, "a test process stopped early", output[-300:])
    for f, v in zip(work, views):
        rows = f["semantic"]["bestEffort"]["lines"]
        totals["functions"] += 1
        totals["runs"] += rounds
        totals["before"] += len(rows)
        totals["after"] += len(v["lines"])
        totals["goto before"] += sum("goto " in r["text"] for r in rows)
        totals["goto after"] += sum("goto " in r["text"] for r in v["lines"])
        saves = {h["line"] for h in v["hidden"] if h["reason"].endswith("the caller.")}
        totals["lines"] += sum(n not in saves and r["ir"] not in ("variable", "label", "unreached") and not r["text"].strip().startswith("}") for n, r in enumerate(rows))
    return totals, failures


def main():
    results, failures = {}, []
    with tempfile.TemporaryDirectory(prefix="ghost-readable-") as folder:
        tmp = Path(folder)
        (tmp / "f.c").write_text(SOURCE)
        jobs = [(f"input{i}", Path(p).resolve(), "auto") for i, p in enumerate(sys.argv[1:])]
        if not jobs:
            for arch in ("arm64", "x86_64"):
                for level in ("O0", "O2", "Os"):
                    for file in (tmp / "f.c", *(ZLIB / f"{n}.c" for n in ("adler32", "compress", "uncompr"))):
                        obj = tmp / f"{arch}-{level}-{file.stem}.o"
                        made = run("clang", "-arch", arch, "-" + level, "-I", ZLIB, "-c", file, "-o", obj)
                        assert made.returncode == 0, made.stderr
                        jobs.append((obj.stem, obj, arch))
        with ThreadPoolExecutor(2) as pool:
            for (name, *_), (totals, bad) in zip(jobs, pool.map(lambda j: program(tmp, *j), jobs)):
                results[name] = totals
                failures += bad
        if not sys.argv[1:] or RANDOM:
            count, seed = map(int, (RANDOM or "1200,1").split(","))
            results["random"], bad = compare(tmp, "random", *random_bodies(tmp, count, seed), rounds=60, events=2000)
            failures += bad
    if sys.argv[1:]:
        for name, totals in results.items():
            print(name, totals)
    assert not failures, "\n".join(failures[:20])
    t = {k: sum(r[k] for r in results.values()) for k in next(iter(results.values()))}
    runs = t["runs"]
    assert t["functions"] >= 50 and t["ended"] > runs / 2, t
    print(f"PASS readable lines against the original lines: {t['functions']} functions, {runs} runs ({t['ended']} to the end), "
          f"{t['ran']} of {t['lines']} statements reached; {t['before']} lines became {t['after']}, "
          f"{t['goto before']} jumps became {t['goto after']}")


if __name__ == "__main__":
    main()
