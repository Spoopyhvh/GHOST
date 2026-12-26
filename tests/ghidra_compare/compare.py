"""GHOST against Ghidra on the same stripped programs.

    python3 tests/ghidra_compare/compare.py TOOLS OUT.json [--sources DIR] [--held-out]

TOOLS is a folder with an unpacked Ghidra release (app/ghidra_*), a JDK
(jdk/*/Contents/Home) and room for the library sources. Both tools run with
default settings. Everything after their output is the same code for both,
except the name fixes in Ghost.source and Ghidra.source, listed in README.md.
"""
import collections
import concurrent.futures as futures
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
CLI = Path(os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI"))
SOURCES = {
    "zlib": ("https://github.com/madler/zlib/releases/download/v1.3.1/zlib-1.3.1.tar.gz",
             "9a93b2b7dfdac77ceba5a558a580e74667dd6fede4585b91eefb60f03b72df23", "1.3.1",
             "adler32 compress crc32 deflate gzclose gzlib gzread gzwrite infback inffast inflate inftrees trees uncompr zutil".split(),
             ["-DHAVE_UNISTD_H", "-DSTDC"]),
    "cjson": ("https://codeload.github.com/DaveGamble/cJSON/tar.gz/c859b25da02955fef659d658b8f324b5cde87be3",
              "880a86445ad5cf38f877bac31198268d8fac5d2ce996ebf55d3066a4109ddd8d", "1.7.19", ["cJSON"], ["-DCJSON_HIDE_SYMBOLS"]),
    "heatshrink": ("https://codeload.github.com/atomicobject/heatshrink/tar.gz/b9ac05e912e1184b55c5d815b280486de10f331f",
                   "f44fe0e842e7c557a745a57449ebab413d62616e62d27f85c9c26e25e5f7a893", "0.4.1", ["heatshrink_encoder", "heatshrink_decoder"], []),
}
# Historical held-out set. Individual failures have since been investigated.
# Keep the flag for reproducing the original workload.
HELD_OUT = {
    "md4c": ("https://codeload.github.com/mity/md4c/tar.gz/refs/tags/release-0.5.2",
             "55d0111d48fb11883aaee91465e642b8b640775a4d6993c2d0e7a8092758ef21", "0.5.2", ["src/md4c", "src/md4c-html", "src/entity"], []),
    "tommath": ("https://codeload.github.com/libtom/libtommath/tar.gz/refs/tags/v1.3.0",
                "6d099e93ff00fa9b18346f4bcd97dcc48c3e91286f7e16c4ac5515a7171c3149", "1.3.0", ["bn_[!d]*"], ["-Wl,-undefined,dynamic_lookup"]),
}
if "--held-out" in sys.argv:
    SOURCES = HELD_OUT
    # libtommath names random sources of other systems in code that never runs.
ARCHES, LEVELS = ("arm64", "x86_64"), ("O0", "O2")
CARRIERS = {"arm64": ["x%d" % n for n in range(8)], "x86_64": ["rdi", "rsi", "rdx", "rcx", "r8", "r9"]}
WORD_ARGUMENTS = {
    "arm64": {f"w{i}": f"x{i}" for i in range(8)},
    "x86_64": dict(zip(("edi", "esi", "edx", "ecx", "r8d", "r9d"), CARRIERS["x86_64"])),
}
SIMD = {arch: [prefix + str(i) for i in range(8)] for arch, prefix in (("arm64", "v"), ("x86_64", "xmm"))}
SIMD_TYPE = "unsigned long long __attribute__((vector_size(16)))"
QUIET = ["-std=gnu17", "-fno-strict-aliasing", "-fwrapv", "-w", "-Wno-int-conversion", "-Wno-incompatible-pointer-types", "-Wno-return-type",
         "-Wno-incompatible-function-pointer-types", "-Werror=implicit-function-declaration", "-Wno-return-mismatch"]
LIMIT = 10


def run(*args, timeout=120, **more):
    return subprocess.run([str(a) for a in args], capture_output=True, text=True, errors="replace", timeout=timeout, **more)


def need(done):
    assert done.returncode == 0, (done.args, done.stderr[-3000:])
    return done.stdout


# --- Programs ---------------------------------------------------------------
def fetch(folder):
    for name, (url, digest, *_) in SOURCES.items():
        archive, tree = folder / f"{name}.tgz", folder / name
        if not archive.exists():
            archive.write_bytes(urllib.request.urlopen(url).read())
        assert hashlib.sha256(archive.read_bytes()).hexdigest() == digest, archive
        if not tree.exists():
            tree.mkdir()
            need(run("tar", "xzf", archive, "-C", tree, "--strip-components", "1"))


def build(work, sources, lib, arch, level, *, workload_source=None):
    """The program with symbols, and two stripped copies of it."""
    _, _, _, files, defines = SOURCES[lib]
    p = work / f"{lib}-{arch}-{level}"
    p.mkdir()
    files = [str(f.relative_to(sources / lib))[:-2] for pattern in files for f in sorted((sources / lib).glob(pattern + ".c"))]
    unit = {f: p / (Path(f).name + ".o") for f in files}
    cc = ["clang", "-arch", arch]
    for f in files:
        need(run(*cc, "-" + level, "-g", "-fvisibility=hidden", *defines, "-c", sources / lib / (f + ".c"), "-o", unit[f]))
    need(run(*cc, "-" + level, "-c", HERE / "main.c", "-o", p / "main.o"))
    objects = [p / "main.o"] + list(unit.values())
    for name, more in (("full", []), ("bare-full", ["-Wl,-no_function_starts"])):
        need(run(*cc, *objects, *defines, *more, "-o", p / name))
    need(run("dsymutil", p / "full", "-o", p / "full.dSYM"))
    for full, stripped in (("full", "program"), ("bare-full", "bare")):
        shutil.copy(p / full, p / stripped)
        need(run("strip", p / stripped))
    left = [l for l in need(run("nm", p / "program")).splitlines() if " T " in l or " t " in l]
    assert all("__mh_execute_header" in l for l in left), left[:3]
    # The harness, with a jump to each library function the workload names.
    symbols = truth_symbols(p)
    workload, shims = p / "workload.o", []
    need(run(*cc, "-O1", *defines, *QUIET[3:], "-I", sources / lib, "-c", workload_source or HERE / f"{lib}_workload.c", "-o", workload))
    for line in need(run("nm", "-u", workload)).split():
        if line in symbols:
            a = symbols[line]
            jump = (f" movz x16,#{a & 0xffff}\n movk x16,#{a >> 16 & 0xffff},lsl #16\n movk x16,#{a >> 32 & 0xffff},lsl #32\n br x16"
                    if arch == "arm64" else f" movabsq ${a},%r11\n jmpq *%r11")
            shims.append(f".globl {line}\n{line}:\n{jump}\n")
    (p / "shims.s").write_text(".text\n.p2align 2\n" + "".join(shims))
    need(run(*cc, "-dynamiclib", workload, p / "shims.s", "-o", p / "harness.dylib"))
    # Every test copy uses a jump at one entry to the slot in the data segment.
    return p


def truth_symbols(p):
    return {n: int(a, 16) for a, _, n in (l.split() for l in need(run("nm", p / "full")).splitlines() if not l.startswith(" "))}


def code_starts(program):
    """Function starts in the code section, from the symbol table."""
    text = need(run("otool", "-l", program))
    m = re.search(r"sectname __text\n\s+segname __TEXT\n\s+addr (\w+)\n\s+size (\w+)\n\s+offset (\d+)", text)
    low, size, offset = int(m[1], 16), int(m[2], 16), int(m[3])
    starts = {}
    for l in need(run("nm", program)).splitlines():
        part = l.split()
        if len(part) == 3 and part[1] in "tT" and low <= int(part[0], 16) < low + size:
            starts.setdefault(int(part[0], 16), part[2].lstrip("_"))
    return low, size, offset, starts


def truth(p):
    """Starts from the symbol table, prototypes from the debug information."""
    low, size, offset, starts = code_starts(p / "full")
    entries, stack = {}, []
    for block in re.split(r"\n\n+", need(run("dwarfdump", "--debug-info", p / "full.dSYM"))):
        m = re.match(r"(0x\w+):( +)(DW_TAG_\w+|NULL)(.*)", block, re.S)
        if not m:
            continue
        depth = len(m[2])
        del stack[max(0, (depth - 3) // 2):]
        attributes = {}
        for a in re.finditer(r"DW_AT_(\w+)\s+\((.*?)\)\n?(?=\s*DW_AT|\s*$)", m[4], re.S):
            attributes[a[1]] = a[2]
        entry = {"tag": m[3][7:], "at": attributes, "in": stack[-1] if stack else None, "kids": []}
        if stack:
            stack[-1]["kids"].append(entry)
        entries[int(m[1], 16)] = entry
        stack.append(entry)

    def kind(ref):
        """(kind, bytes) of a type, with typedefs and qualifiers removed."""
        if ref is None:
            return ["void", 0]
        e = entries.get(int(ref.split()[0], 16))
        if e is None:
            return ["unknown", 0]
        t = e["tag"]
        if t in ("typedef", "const_type", "volatile_type", "restrict_type", "atomic_type"):
            return kind(e["at"].get("type"))
        if t == "pointer_type":
            return ["pointer", 8]
        size = int(e["at"].get("byte_size", "0"), 0)
        if t == "enumeration_type":
            return ["int" if "signed" in str(kind(e["at"].get("type"))) else "uint", size]
        if t == "base_type":
            code = e["at"].get("encoding", "")
            return ["float" if "float" in code else "uint" if "unsigned" in code or "boolean" in code else "int", size]
        return ["struct", size]

    functions = {}
    for e in entries.values():
        if e["tag"] != "subprogram" or "low_pc" not in e["at"]:
            continue
        a, origin = int(e["at"]["low_pc"], 16), e
        kids = e["kids"]
        if "abstract_origin" in e["at"]:
            origin = entries[int(e["at"]["abstract_origin"].split()[0], 16)]
            kids = origin["kids"]
        params = [kind(k["at"].get("type")) for k in kids if k["tag"] == "formal_parameter"]
        functions[a] = {"name": origin["at"].get("name", "?").strip('"'), "size": int(e["at"]["high_pc"], 16) - a,
                        "params": params, "returns": kind(origin["at"].get("type")),
                        "varargs": any(k["tag"] == "unspecified_parameters" for k in kids),
                        # The compiler says that this one no longer follows the platform convention.
                        "custom": "DW_CC_nocall" in e["at"].get("calling_convention", "")}
    return {"text": [low, size, offset], "starts": starts, "functions": functions}


# --- The two tools ----------------------------------------------------------
def cached(tools, program, kind, version, work):
    """A tool's answer for one program, kept so that only counting is repeated."""
    key = hashlib.sha256(program.read_bytes() + version).hexdigest()
    store = tools / "answers" / f"{kind}-{key}.json"
    if not store.exists():
        store.parent.mkdir(exist_ok=True)
        began = time.time()
        report = work()
        store.write_text(json.dumps({"seconds": time.time() - began, "report": report}))
    answer = json.loads(store.read_text())
    return answer["seconds"], answer["report"]


class Ghost:
    name = "GHOST"
    registers = re.compile(r"\b(?:in_)?(?:[xwvdsqbh]\d+|sp|flags|cmp_[lr]|r[a-ds][xpi]|r[sd]i|r\d+|e[a-ds][xpi]|e[sd]i|xmm\d+)\b")

    def __init__(self, program, arch, tools):
        self.arch = arch
        self.seconds, self.report = cached(tools, program, "ghost", CLI.read_bytes(), lambda: json.loads(
            need(run(CLI, program, "auto", "0", "65536", "--best-effort", timeout=60))))
        self.functions = {int(f["address"], 16): f for f in self.report["functions"]}

    def starts(self):
        return set(self.functions)

    def lines(self, a):
        f = self.functions.get(a)
        if not f:
            return None
        s = f["semantic"]
        for k in ("integerLeafLines", "stackFunctionLines", "bufferFunctionLines", "floatingPointLines"):
            if f.get(k):
                return f[k]
        return s["lines"] if s["status"] == "modeled" else s.get("bestEffort", {}).get("lines")

    def text(self, a):
        lines = self.lines(a)
        return None if lines is None else "\n".join(l["text"] for l in lines)

    @staticmethod
    def statement(line):
        text = re.sub(r"/\*.*?\*/", "", line["text"]).strip()
        # Only the explicit terminal IR has a defined stop effect. A trap
        # reached by a replacement fails the comparison like any other signal.
        if line["ir"] == "leave.trap" and text == "__trap();":
            return "ghost_trap();"
        # Only close the explicit fallback for a checked local dispatch.
        # Preserve the engine's case labels, including any mistakes: a bad
        # target must fail execution rather than silently select a case.
        if line["ir"] == "leave.jump" and line.get("checkedDispatch") is True:
            cases = line.get("switch", {}).get("cases", [])
            targets = [c.get("target") for c in cases]
            if (targets and all(targets) and re.fullmatch(
                    r"switch \((?:r[a-z0-9]+|x[0-9]+)\) \{(?: case \d+ull: goto block_\d+;)+ default: __jump\(\); \}", text)):
                labels = re.findall(r"case (\d+)ull:", text)
                if set(labels) == {str(int(target, 16)) for target in targets}:
                    return text.replace("default: __jump();", "default: ghost_trap();")
        return text

    def unknown(self, a):
        """Unmodeled operations and explicitly missing call inputs prevent replay."""
        lines = self.lines(a)
        missing = {"__missing_stack_arguments"} if any(
            l.get("call", {}).get("missingStackArguments") for l in lines) else set()
        return sorted(missing | {n for l in lines for n in re.findall(r"\b__\w+|undecoded instruction", self.statement(l))
                       if n not in ("__call", "__call_indirect")
                       and not (l["ir"] in ("integer-clz.u64", "unknown.intrinsic")
                                and n in ("__builtin_clz", "__builtin_clzll", "__builtin_trap"))})

    def prototype(self, a):
        text = re.sub(r"/\*.*?\*/", "", self.text(a) or "")
        used = {n for n in CARRIERS[self.arch] if re.search(rf"\bin_{n}\b", text)}
        used |= set(self.functions[a]["semantic"].get("inputs") or []) & set(CARRIERS[self.arch]) if self.functions[a]["semantic"]["status"] == "modeled" else set()
        count = max((CARRIERS[self.arch].index(n) + 1 for n in used), default=0)
        returned = re.findall(r"\breturn\b([^;]*);", text)
        return {"params": [["uint", 8]] * count, "returns": ["uint", 8] if any(r.strip() for r in returned) else ["void", 0]}

    def call(self, text):
        """Put each argument where the line says it is: a named register or the stack."""
        m = re.search(r"(__call(?:_indirect\([^()]*\))?)\((.*)\);$", text)
        if not m:
            return text
        carriers, arm = CARRIERS[self.arch], self.arch == "arm64"
        given = [p.strip() for p in re.split(r",(?![^(]*\))", m[2]) if p.strip()]
        stack = [p for p in given if p.startswith("*(")]
        supplied_stack = stack
        # A 16-byte SysV copy can start at rsp + 8. Passing __int128
        # would introduce an extra eight bytes of alignment there.
        if not arm:
            slots = []
            for operand in stack:
                copy = re.fullmatch(r"\*\(uint128_t \*\)\((rsp(?: \+ \d+)?)\)", operand)
                if copy:
                    slots.extend([f"*(uint64_t *)({copy[1]})", f"*(uint64_t *)({copy[1]} + 8)"])
                else:
                    slots.append(operand)
            stack = slots
        # vector_t is an integer for arithmetic. At the ABI boundary use
        # the SIMD bank and preserve register indices even when there are gaps.
        vectors = SIMD[self.arch]
        count = max((i + 1 for i, r in enumerate(vectors) if r in given), default=0)
        simd = [f"({SIMD_TYPE}){r}" if r in given else f"({SIMD_TYPE})(vector_t)0" for r in vectors[:count]]
        other = [p for p in given if p not in carriers and p not in supplied_stack and p not in vectors]
        last = max((carriers.index(p) + 1 for p in given if p in carriers), default=0)
        full = len(carriers) if stack and not arm else last
        args = [n if n in given else "0" for n in carriers[:full]] + simd + other + stack
        shape = "()"
        if stack and arm:
            # Variable arguments use the stack, however many registers are free.
            rest = [re.match(r"[*][(](\w+)", p)[1] for p in stack] if full == len(carriers) else ["..."]
            shape = "(" + ", ".join(["uint64_t"] * full + [SIMD_TYPE] * count + rest) + ")"
        return text[:m.start()] + m[1] + f"<{shape}>({', '.join(args)});"

    @staticmethod
    def arm_restore_bytes(op):
        """Recognize only positive, aligned, constant stack releases."""
        if op["mnemonic"] == "add":
            m = re.fullmatch(r"sp, sp, #(0x[0-9a-f]+|[0-9]+)(, lsl #12)?", op["operands"])
            if m:
                return int(m[1], 0) << (12 if m[2] else 0)
        if op["mnemonic"] == "ldp":
            m = re.fullmatch(r"x\d+, x\d+, \[sp\], #(0x[0-9a-f]+|[0-9]+)", op["operands"])
            if m:
                return int(m[1], 0)
        return 0

    def arm_leaf(self, a, lines, entry, body):
        """Replay a straight-line helper with non-ABI live inputs or outputs.

        Decoded registers only gate the adapter. All arithmetic, memory
        effects and outputs must come from the emitted statements.
        """
        registers = {f"x{i}": i for i in (*range(16), *range(19, 29))}
        f = self.functions[a]
        state = f["semantic"].get("bestEffort", {}).get("extraState", {})
        observed = (state.get("confidence") == "inferred" and state.get("callers") and
                    state.get("kind") in ("leaf", "epilogue"))
        frame = {"x29": 29, "sp": 31}
        if observed:
            registers.update({r: slot for r, slot in frame.items() if r in state["inputs"]})
        if (f["semantic"].get("status") != "partial" or not entry.issubset(registers) or
                not body.endswith("return x0;") or body.count("return ") != 1):
            return
        effects = collections.defaultdict(list)
        for line in lines:
            if line["ir"] != "variable":
                effects[int(line["address"], 16)].append(self.statement(line))
        if not hasattr(self, "_arm_code"):
            self._arm_code = {int(i["address"], 16): i for i in self.report["instructions"]}
        end = int(f["end"], 16)
        if end <= a or end - a != 4 * len(effects):
            return

        def wide(r):
            if r == "fp":
                return "x29"
            if r == "nzcv":
                return "flags"
            return "x" + r[1:] if r.startswith("w") else r

        outputs = set()
        release = 0
        last_write = {}
        for pc in range(a, end, 4):
            op = self._arm_code.get(pc)
            if not op or pc not in effects:
                return
            if pc == end - 4:
                if op["mnemonic"] != "ret" or op["operands"] or effects[pc] != ["return x0;"]:
                    return
                break
            if op["flow"] != "next":
                return
            # x16 and x17 are already consumed by the entry shim. A frame
            # or flags dependency needs explicit caller evidence.
            if any(wide(r) not in registers and r not in ("xzr", "wzr", "q0") and
                   not (observed and r == "nzcv")
                   for r in op["reads"] + op["writes"]):
                return
            if "nzcv" in op["reads"] and "flags" not in last_write:
                return
            if "sp" in op["writes"]:
                delta = self.arm_restore_bytes(op)
                if not observed or "sp" not in state["outputs"] or not delta or delta % 16:
                    return
                release += delta
                if release > 1024 * 1024:
                    return
            if "fp" in op["writes"] or "x29" in op["writes"]:
                return
            written = set()
            for stmt in effects[pc]:
                if m := re.fullmatch(r"(x\d+|sp|flags|cmp_l|cmp_r) = [^;]+;", stmt):
                    written.add(m[1])
                elif stmt.startswith("memcpy(&v0,") and stmt.endswith(", 16);"):
                    written.add("q0")
                elif not stmt.startswith(("*(uint", "memcpy((void *)")):
                    return
            # A local compare may feed the adjacent select. If flags escape,
            # the producer check below still requires an explicit later write.
            select = self._arm_code.get(pc + 4, {})
            if (written == {"cmp_l", "cmp_r"} and observed
                    and op["mnemonic"] in ("cmp", "cmn") and op["writes"] == ["nzcv"]
                    and select.get("mnemonic") in ("cset", "csel", "csinc") and "nzcv" in select["reads"]
                    and any("cmp_l" in stmt and "cmp_r" in stmt for stmt in effects[pc + 4])):
                last_write["flags"] = pc
                continue
            if written != {wide(r) for r in op["writes"]}:
                return
            last_write.update(dict.fromkeys(written, pc))
            outputs.update(written)

        if observed and any(r not in outputs or state["producers"].get(r) != hex(last_write[r])
                            for r in state["outputs"]):
            return
        # Keep the caller's red zone intact. The compiler may use registers
        # absent from the C body, so restore the untouched ones as well.
        save = [f"str x{i}, [sp, #{8*i}]" for i in (*registers.values(), 30) if i != 31]
        save += [f"str q{i}, [sp, #{256+16*i}]" for i in range(32)]
        asm = [".text", ".globl _recovered", ".p2align 2", "_recovered:", "sub sp, sp, #896", *save,
               "mrs x16, NZCV", "str x16, [sp, #136]", "mov x0, sp", "bl _recovered_leaf",
               "ldr x16, [sp, #136]", "msr NZCV, x16"]
        asm.extend(s.replace("str ", "ldr ") for s in save)
        asm.append("add sp, sp, #896")
        if release >> 12:
            asm.append(f"add sp, sp, #{release >> 12}, lsl #12")
        if release & 4095:
            asm.append(f"add sp, sp, #{release & 4095}")
        asm.append("ret")
        code = ['#include "ghost_prelude.h"', "__asm__(" + json.dumps("\n".join(asm)) + ");",
                "void recovered_leaf(uint64_t *state) {"]
        for r in sorted(entry):
            value = "(uint64_t)state + 896" if r == "sp" else f"state[{registers[r]}]"
            code.append(f"uint64_t in_{r} = {value};")
        code.append(body.removesuffix("return x0;"))
        # Reject a mismatched result before applying the checked immediate.
        # The native SP never takes an arbitrary value from generated code.
        if release:
            code.append(f"if (sp != in_sp + {release}) ghost_trap();")
            outputs.remove("sp")
        if "flags" in outputs:
            code.append("state[17] = (flags & 15ull) << 28;")
            outputs.remove("flags")
        for r in sorted(outputs | {"x0"}):
            code.append("memcpy(state + 32, &v0, 16);" if r == "q0" else f"state[{registers[r]}] = {r};")
        return ["\n".join(code) + "\n}\n"]

    @staticmethod
    def arm_tail_entry(saved):
        """Snapshot live saved registers before the C prologue can reuse them."""
        # The eight integer argument registers are already occupied. Pass
        # additional 64-bit values on the stack, with a separate slot for LR.
        size = (8 * (len(saved) + 1) + 15) & ~15
        asm = [".text", ".globl _recovered", ".p2align 2", "_recovered:",
               f"sub sp, sp, #{size}", f"str x30, [sp, #{size - 8}]"]
        asm.extend(f"str {reg}, [sp, #{8 * i}]" for i, reg in enumerate(saved))
        asm.extend(["bl _recovered_body", f"ldr x30, [sp, #{size - 8}]", f"add sp, sp, #{size}", "ret"])
        return "__asm__(" + json.dumps("\n".join(asm)) + ");\n"

    def arm_probe(self, lines, i):
        """Bridge a Darwin frame probe through the printed GOT load.

        The import alone doesn't identify an indirect call. Verify the
        live target too, and actually call it with the recovered x9.
        """
        row = lines[i]
        call = row["call"]
        if (call.get("convention") != "Apple ARM64" or i < 3 or
                not any(s["kind"] == "import" and s["name"] == "___chkstk_darwin"
                        for s in self.report["symbols"])):
            return
        prefix = [self.statement(l) for l in lines[i-3:i]]
        page = re.fullmatch(r"x16 = (\d+)ull;", prefix[1])
        load = re.fullmatch(r"x16 = \*\(uint64_t \*\)\(x16(?: \+ (\d+))?\);", prefix[2])
        if not page or not load:
            return
        size = re.fullmatch(r"x9 = \(uint32_t\)\((\d+)u\);", prefix[0])
        allocation = 0
        for l in lines[i+1:i+3]:
            subtract = re.fullmatch(r"sp = sp - (\d+);", self.statement(l))
            if not subtract:
                break
            allocation += int(subtract[1])
        if not size and not allocation:
            return
        slot = int(page[1]) + int(load[1] or 0)
        if slot % 8 or not any(s["name"] == "__got" and
                0 <= slot - int(s["address"], 16) <= int(s["fileSize"], 16) - 8
                for s in self.report["sections"]):
            return "#error invalid stack probe slot"
        regs = call["unknownResults"]
        # A probe can preserve both banks. Require a contiguous prefix of
        # each and bind every reported register around the actual call.
        integers, vectors = CARRIERS["arm64"], SIMD["arm64"]
        gp = [r for r in regs if r in integers]
        vec = [r for r in regs if r in vectors]
        if (not size or int(size[1]) != allocation or not 0 < allocation <= 1024 * 1024
                or allocation % 16 or not gp or len(gp) + len(vec) != len(regs)
                or gp != integers[:len(gp)] or vec != vectors[:len(vec)]
                or call["arguments"] or call["stackArguments"] or call["stackArgumentsMayBeMissing"]):
            return "#error unsupported stack probe operands"
        lhs = regs[0] if len(regs) == 1 else "(" + ", ".join(regs) + ")"
        if self.statement(row) != lhs + " = __call_indirect(x16)();":
            return "#error incomplete stack probe results"
        # Model the actual register effects, including every printed result.
        bound = regs + ["x9", "x16"]
        declarations, operands, outputs = [], [], []
        for r in bound:
            typ = SIMD_TYPE if r in vec else "uint64_t"
            constraint = "w" if r in vec else "r"
            declarations.append(f'register {typ} probe_{r} __asm__("{r}") = ({typ}){r};')
            operands.append(f'"+{constraint}"(probe_{r})')
            if r in regs:
                outputs.append(f"{r} = (__typeof__({r}))probe_{r};")
        return "\n".join([
            '{ extern void ghost_probe(void) __asm__("___chkstk_darwin");',
            'if (x16 != (uint64_t)&ghost_probe) ghost_trap();',
            *declarations,
            f'__asm__ volatile("blr x16" : {", ".join(operands)} : : "x17", "x30", "memory", "cc");',
            *outputs, '}'])

    def sources(self, a):
        code = []
        has_call = False
        result_shims = {}
        depth = 0
        lines = self.lines(a)
        if any(l.get("call", {}).get("missingStackArguments") for l in lines):
            return ["#error missing stack arguments\n"]
        low, high = ("x0", "x1") if self.arch == "arm64" else ("rax", "rdx")
        for index, l in enumerate(lines):
            if l["ir"] == "unreached":
                continue
            depth = max(depth, -(l.get("stackOffset") or 0), -(l.get("stack", {}).get("slot") or 0))
            raw = l["text"]
            has_call |= "__call" in raw
            text = self.call(self.statement(l))
            if self.arch == "arm64" and "call" in l and "__call_indirect(x16)<()>()" in text:
                probe = self.arm_probe(lines, index)
                if probe:
                    code.append(probe)
                    continue
            # The target of a direct call is in the comment.
            target = None
            if "__call<" in text:
                target = re.search(r"/\* (?:bl|call|b|jmp) #?(0x[0-9a-f]+)", raw)
                result = l.get("call", {}).get("indirectResult")
                if self.arch == "arm64" and not result and re.search(r"\bx8\b", text.split("__call<", 1)[1]):
                    return ["#error missing x8 call evidence\n"]
                if result and self.arch == "arm64":
                    # x8 is a separate carrier, never a positional argument.
                    # Use only the address and operands actually printed.
                    vector = rf"(?:\({re.escape(SIMD_TYPE)}\)v0, )?"
                    match = re.fullmatch(rf"((?:x0 = )?)__call<\(\)>\(((?:x[0-7], )*)({vector})x8\);", text)
                    if not (target and match and result.get("register") == "x8" and
                            result.get("confidence") == "inferred" and result.get("store")):
                        return ["#error incomplete indirect result call\n"]
                    n = match[2].count(",")
                    if n > 6 or match[2] != "".join(f"x{i}, " for i in range(n)):
                        return ["#error unsupported indirect result arguments\n"]
                    # Keep x0..xN in place. The next two ABI slots carry the
                    # result address and destination to a tail-call shim.
                    name = f"ghost_indirect_{n}" + ("_v" if match[3] else "")
                    asm = (f".text\n.p2align 2\n_{name}:\n mov x8, x{n}\n br x{n+1}\n")
                    params = ", ".join(["uint64_t"] * (n + 2))
                    if match[3]:
                        params += ", " + SIMD_TYPE
                    result_shims[name] = f'extern uint64_t {name}({params});\n__asm__({json.dumps(asm)});\n'
                    extra_vector = ", " + match[3][:-2] if match[3] else ""
                    text = f"{match[1]}{name}({match[2]}x8, {target[1]}ull{extra_vector});"
                elif target:
                    text = re.sub(r"__call<(.*?)>\(", rf"((uint64_t(*)\1){target[1]}ull)(", text)
            text = re.sub(r"__call_indirect\(([^(),]+)\)<(.*?)>\(", r"((uint64_t(*)\2)(\1))(", text)
            text = re.sub(r"__call_indirect\(([^(),]+), ([^(),]+)\)<(.*?)>\(", r"((uint64_t(*)\3)*(uint64_t *)((\1) + (\2)))(", text)
            if self.arch == "x86_64":
                text = re.sub(r"__call_indirect\((r\w+), (r\w+(?: \* [1248])?), (-?\d+)\)<(.*?)>\(",
                              r"((uint64_t(*)\4)*(uint64_t *)((\1) + (\2) + (\3)))(", text)
            # A sole v0/xmm0 assignment names the SIMD return bank. Read
            # its bits through the vector ABI, without inferring a scalar
            # type or treating a list of possible clobbers as a result.
            if text.startswith(f"{SIMD[self.arch][0]} = ((uint64_t(*)"):
                text = text.replace("((uint64_t(*)", f"(vector_t)(({SIMD_TYPE}(*)", 1)
            # Capture both physical result registers of a local call only
            # when the printed pair is consumed in this basic block. This
            # does not infer the callee's C type or recreate missing stores.
            pair = re.fullmatch(rf"\({low}, {high}(?:, \w+)*\) = (\(\(uint64_t\(\*\).+);", text)
            runtime = re.search(r"; imported ___?(?:u?div|u?mod|mul|ashl|ashr|lshr)ti3;", raw)
            consumed = set()
            if pair and target and int(target[1], 16) in self.functions and "; imported " not in raw:
                for later in lines[index + 1:]:
                    stmt = self.statement(later)
                    if "__call" in stmt or re.search(r"[{}]|:$|\bgoto\b", stmt):
                        break
                    lhs, _, rhs = stmt.partition(" = ")
                    consumed.update(reg for reg in (low, high) if re.search(rf"\b{reg}\b", rhs or stmt))
                    if (lhs in (low, high) and lhs not in consumed) or stmt.startswith("return "):
                        break
            if pair and (runtime or consumed == {low, high}):
                call = pair[1].replace("uint64_t", "uint128_t", 1)
                text = (f"{{ uint128_t pair = {call}; {low} = (uint64_t)pair; "
                        f"{high} = (uint64_t)(pair >> 64); }}")
            text = re.sub(r"^\((\w+)(?:, \w+)+\) = ", r"\1 = ", text)
            code.append(text + ";" if re.fullmatch(r"\w+:", text) else text)
        body = "\n  ".join(code)
        entry = set(re.findall(r"\bin_(\w+)", body))
        carriers = CARRIERS[self.arch]
        for n in self.functions[a]["semantic"].get("inputs") or []:
            if not re.search(rf"\b{n}\b[^;\n]*;", "\n".join(c for c in code if re.match(r"u?int\d+_t ", c))):
                body = f"uint64_t {n} = in_{n};\n  " + body
                entry.add(n)
        top = "(uint64_t)(frame + sizeof frame - 512)"
        # Reserve room for caller arguments above entry and the 128-byte
        # red zone below the deepest known stack address. Unknown dynamic
        # depths still have only the original minimum allocation guaranteed.
        size = max(16384, (depth + 512 + 128 + 15) & ~15)
        if size > 1024 * 1024 and entry & {"sp", "rsp"}:
            return ["#error recovered stack frame exceeds the 1 MiB replay limit\n"]
        setup = [f"_Alignas(16) unsigned char frame[{size}]; memcpy(frame + sizeof frame - 512, (char *)__builtin_frame_address(0) + "
                 + ("16" if self.arch == "arm64" else "8") + ", 256);"] if entry & {"sp", "rsp"} else []
        # SIMD argument registers form a separate bank on both platforms.
        # Fill earlier positions even if only a later register is read.
        arm = self.arch == "arm64"
        vectors = SIMD[self.arch]
        count = max((i + 1 for i, r in enumerate(vectors) if r in entry), default=0)
        args = ["uint64_t in_" + n for n in carriers]
        for r in vectors[:count]:
            args.append(f"{SIMD_TYPE} arg_{r}")
            if r in entry:
                setup.append(f"vector_t in_{r} = (vector_t)arg_{r};")
        # Low-word projections name the same argument bank. Keep each ABI
        # position intact and truncate at the boundary, including sparse inputs.
        words = WORD_ARGUMENTS[self.arch]
        for name in sorted(entry.intersection(words)):
            setup.append(f"uint32_t in_{name} = (uint32_t)in_{words[name]};")
        extra = sorted(entry - set(carriers) - set(vectors) - words.keys())
        state = self.functions[a]["semantic"].get("bestEffort", {}).get("extraState", {})
        live_outputs = state.get("confidence") == "inferred" and state.get("outputs")
        require_pair = False
        if arm and (extra or live_outputs) and not has_call:
            leaf = self.arm_leaf(a, lines, entry, body)
            if leaf:
                return leaf
            if live_outputs and state.get("kind") in ("leaf", "epilogue"):
                # An ordinary two-word ABI return also preserves the entire
                # observed state of a leaf whose only extra output is x1.
                producer = state.get("producers", {}).get("x1")
                require_pair = (not extra and not state.get("inputs") and state["kind"] == "leaf"
                                and live_outputs == ["x1"] and producer and any(
                                    l.get("address") == producer and self.statement(l).startswith("x1 = ")
                                    for l in lines))
                if not require_pair:
                    return ["#error cannot replay all inferred ARM64 outputs\n"]
        bridge = ""
        # A leaf with a local frame can read an aggregate destination in
        # x8. Move it into an unused input slot before the C prologue.
        if arm and not has_call and extra == ["sp", "x8"] and "x7" not in entry:
            asm = ".text\n.globl _recovered\n.p2align 2\n_recovered:\n mov x7, x8\n b _recovered_body\n"
            bridge = "__asm__(" + json.dumps(asm) + ");\n"
            setup.append("uint64_t in_x8 = in_x7;")
            extra.remove("x8")
        # Only adapt tail helpers whose extra incoming state is entirely
        # x19..x28. In particular, never move a caller-relative SP or FP.
        if (arm and extra and lines[-1].get("call", {}).get("tail") and
                all(re.fullmatch(r"x(?:19|2[0-8])", n) for n in extra)):
            bridge = self.arm_tail_entry(extra)
            args.extend("uint64_t in_" + n for n in extra)
            extra = []
        for n in extra:
            setup.append(f"uint64_t in_{n} = {top if n in ('sp', 'rsp') else '0xbad0bad0bad0bad0ull'};")
        function = "recovered_body" if bridge else "recovered"
        # After a join, a call-free body with an explicit incoming high
        # word has a defined value even on paths leaving it untouched.
        # Otherwise require a fresh assignment on the straight path to RET.
        result_type = "uint64_t"
        ret = f"return {low};"
        if (not bridge and self.functions[a]["semantic"].get("status") == "partial"
                and ret in body and body.count("return ") == body.count(ret)):
            if (not arm and not has_call and f"uint64_t {high} = in_{high};" in code
                    and any(row.startswith(f"{high} = ") for row in code)):
                result_type = "uint128_t"
            elif body.count(ret) == 1:
                for row in reversed(body.split(ret)[0].splitlines()):
                    if re.search(r"[{}]|:;?$|\bgoto\b|\(\*\)|ghost_indirect_", row):
                        break
                    if row.strip().startswith(f"{high} = "):
                        result_type = "uint128_t"
                        break
        if result_type == "uint128_t":
            body = body.replace(ret, f"return ((uint128_t){high} << 64) | (uint64_t){low};")
        elif require_pair:
            return ["#error cannot publish the inferred x1 result\n"]
        header = "".join(result_shims.values()) + f"{bridge}{result_type} {function}({', '.join(args)})"
        # GHOST tracks the SIMD result as a live-out alongside its integer
        # return. Publish that register too, without consulting debug types.
        # A nested call can clobber this register without assigning it
        # in the printed body. Never publish a stale pre-call value.
        result = vectors[0]
        if re.search(rf"\bvector_t {result}\b", body):
            constraint = "w" if arm else "x"
            publish = (f'register {SIMD_TYPE} out '
                       f'__asm__("{result}") = (__typeof__(out)){result}; '
                       f'__asm__ volatile("" : : "{constraint}"(out));')
            # Preserve a post-call definition across a structured if only
            # when it is fresh on both the taken and the bypass path.
            # Other blocks and jump targets remain conservative barriers.
            fresh = False
            bypass = []
            rows = body.splitlines()
            for i, row in enumerate(rows):
                stmt = row.strip()
                if re.fullmatch(r"if \(.*\) \{", stmt) and "(*)" not in stmt:
                    bypass.append(fresh)
                elif stmt == "}" and bypass:
                    fresh = bypass.pop() and fresh
                elif "{" in stmt or "}" in stmt:
                    bypass.clear()
                    fresh = False
                elif stmt.endswith(":;") or "(*)" in stmt:
                    fresh = False
                elif stmt.startswith(f"memcpy(&{result},") or stmt.startswith(f"{result} = 0; memcpy("):
                    fresh = True
                elif stmt.startswith(f"{result} = "):
                    fresh = fresh or not re.search(rf"\b{result}\b", stmt.split("=", 1)[1])
                if (not has_call or fresh) and re.fullmatch(r"return \w+;", stmt):
                    rows[i] = "{ " + publish + " " + stmt + " }"
            body = "\n".join(rows)
        return [f'#include "ghost_prelude.h"\n{header} {{\n  ' + "\n  ".join(setup) + f"\n  {body}\n}}\n"]


class Ghidra:
    name = "Ghidra"
    registers = re.compile(r"\b(?:in|unaff|extraout|extraout_var|register)_\w+\b")
    trouble = re.compile(r"halt_baddata|UNRECOVERED_JUMPTABLE|WARNING: (?:Bad instruction|Truncating|Control flow encountered|Could not recover jumptable|Unimplemented)[^*\n]*")
    known = re.compile(r"CONCAT\d+|SUB\d+|ZEXT\d+|SEXT\d+|S?CARRY\d|SBORROW\d|ABS|NAN|SQRT|POPCOUNT|LZCOUNT")

    def __init__(self, program, arch, tools):
        app, java = next((tools / "app").glob("ghidra_*")), next((tools / "jdk").glob("*/Contents/Home"))
        self.arch = arch

        def analyze():
            with tempfile.TemporaryDirectory(prefix="ghidra-compare-") as folder:
                out = Path(folder) / "out.json"
                log = run(app / "support/analyzeHeadless", folder, "compare", "-import", program, "-scriptPath", HERE, "-postScript",
                          "GhostExport.java", out, "-deleteProject", timeout=900, env={**os.environ, "JAVA_HOME": str(java)})
                assert out.exists(), log.stdout[-3000:]
                return json.loads(out.read_text())
        self.seconds, self.report = cached(tools, program, "ghidra", (HERE / "GhostExport.java").read_bytes() + app.name.encode(), analyze)
        self.all = {int(f["address"], 16): f for f in self.report["functions"]}
        self.functions = {a: f for a, f in self.all.items() if f["block"] == "__text"}
        self.symbols = {s["name"]: s for s in self.report["symbols"]}
        self.byname = {f["name"]: (a, f) for a, f in self.all.items() if f["block"] != "EXTERNAL"}

    def starts(self):
        return set(self.functions)

    def text(self, a):
        f = self.functions.get(a)
        return f.get("c") if f and f.get("completed") else None

    def unknown(self, a):
        text = self.functions[a]["c"]
        bad = {m[0].strip() for m in self.trouble.finditer(text)}
        plain = re.sub(r'/\*.*?\*/|"(?:\\.|[^"\\])*"', "", text, flags=re.S)
        for n in re.findall(r"\b([A-Za-z]\w*)\s*\(", plain):
            if not (self.known.fullmatch(n) or n in self.byname or n in ("if", "for", "while", "switch", "return", "sizeof", "code", "do", "else", "case")
                    or re.fullmatch(TYPES, n)
                    or re.match(r"_|FUN_|thunk_|entry$|\w*(?:printf|mem\w+|str\w+)$", n) or n in LIBC):
                bad.add(n)
        return sorted(bad)

    def prototype(self, a):
        f = self.functions[a]
        shape = lambda t: ["pointer", 8] if t["kind"] == "pointer" else [t["kind"], t["size"]]
        names = {"BooleanDataType": "uint", "CharDataType": "int"}
        fix = lambda p: [names.get(p[0], p[0]), p[1]]
        return {"params": [fix(shape(t)) for t in f["params"]], "returns": fix(shape(f["returns"]))}

    def helpers(self, text):
        out = []
        for n, digits in sorted(set(re.findall(r"\b(CONCAT|SUB|ZEXT|SEXT)(\d+)\b", text))):
            splits = [(int(digits[:i]), int(digits[i:])) for i in range(1, len(digits)) if digits[i] != "0"]
            good = [(x, y) for x, y in splits if x <= 16 and y <= 16 and (x + y <= 16 if n == "CONCAT" else x > y if n == "SUB" else y > x)]
            if len(good) != 1:
                continue
            x, y = good[0]
            made = {"CONCAT": x + y, "SUB": y, "ZEXT": y, "SEXT": y}[n]
            t = "undefined%d" % next(s for s in (1, 2, 4, 8, 16) if s >= made)
            out.append({"CONCAT": f"#define CONCAT{digits}(h, l) CAT({t}, h, l, {y})", "ZEXT": f"#define ZEXT{digits}(v) (({t})((undefined16)(v) & MASK({x})))",
                        "SEXT": f"#define SEXT{digits}(v) (({t})SIGN(v, {x}))",
                        "SUB": f"#define SUB{digits}(v, o) (({t})(((undefined16)(v) >> ((o) * 8)) & MASK({y})))"}[n])
        return out

    def sources(self, a):
        f = self.functions[a]
        text = f["c"]
        plain = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
        plain = re.sub(rf"\b{re.escape(f['name'])}\b", "recovered", plain)
        # Documented notation for a part of a variable: x._offset_size_.
        plain = re.sub(r"\b(\w+)\._(\d+)_(\d+)_", lambda m: f"(*(undefined{m[3]} *)((char *)&{m[1]} + {m[2]}))", plain)
        # A 16-byte register is printed as an array, which C cannot assign or return.
        plain = re.sub(r"^undefined1\s+\[16\](?=\s*recovered\b)", "bytes16", plain, flags=re.M)
        plain = re.sub(r"\bundefined1 \(\*\) ?\[16\]", "bytes16 *", plain)
        for n in set(re.findall(r"\bundefined1 (\w+) \[16\]", plain)):
            if not re.search(rf"\b{n}\[", plain):
                plain = re.sub(rf"\bundefined1 {n} \[16\]", f"bytes16 {n}", plain)
        used = set(re.findall(r"\b[A-Za-z_]\w*\b", re.sub(r'"(?:\\.|[^"\\])*"', "", plain)))
        both = []
        for typed in (True, False):
            names = self.helpers(plain)
            for n in sorted(used & set(self.byname)):
                at, g = self.byname[n]
                if n == f["name"]:
                    continue
                if n.startswith("_") and not n.startswith("__") and n[1:] in LIBC:
                    names.append(f"#define {n} {n[1:]}")
                elif g.get("thunk") or "returns" not in g:
                    # A variable argument list needs its prototype on ARM64.
                    shape = VARIADIC.get(n)
                    names.append(f"extern {shape[0]} imported{n}({shape[1]}) __asm__(\"{n}\");\n#define {n} imported{n}" if shape
                                 else f"#define {n} (*(undefined8(*)()){at:#x}ul)")
                else:
                    # A caller may use a result that the callee's own output calls void.
                    returns = g["returns"]["name"] if typed or g["returns"]["name"] != "void" else "undefined8"
                    params = ", ".join(t["name"] for t in g["params"]) or "void"
                    names.append(f"#define {n} (*({returns}(*)({params if typed else ''})){at:#x}ul)")
            here = {g["symbol"]: g for g in f.get("globals", [])}
            labels = set(re.findall(r"^\s*(\w+):", plain, re.M)) | set(re.findall(r"\bgoto (\w+)", plain))
            for n in sorted(used - set(self.byname) - labels):
                g = here.get(n) or here.get(n.lstrip("_")) or self.symbols.get(n) or self.symbols.get(n[1:] if n.startswith("_") else n)
                if not g:
                    continue
                t = g.get("name") if "symbol" in g else g.get("type")
                m = re.fullmatch(r"(.+?) ?\[(\d+)\]", t or "")
                if t in ("string", "TerminatedCString") or (t or "").startswith("char["):
                    names.append(f"#define {n} (*(char(*)[{max(1, g.get('size', 1))}]){g['address']}ul)")
                elif m:
                    names.append(f"#define {n} (*({m[1]}(*)[{m[2]}]){g['address']}ul)")
                else:
                    names.append(f"#define {n} (*({t or 'undefined'} *){g['address']}ul)")
            both.append('#include "ghidra_prelude.h"\n' + "\n".join(names) + "\n" + plain)
        return both


LIBC = set("malloc free calloc realloc memcpy memset memmove memchr memcmp strlen strcpy strcat strcmp strncmp strcasecmp strtod strerror tolower toupper open read write close lseek snprintf sprintf sscanf vsnprintf localeconv abort fabs".split())
VARIADIC = {"___sprintf_chk": ("int", "char *, int, size_t, const char *, ..."), "___snprintf_chk": ("int", "char *, size_t, int, size_t, const char *, ...")}

# --- Counting ----------------------------------------------------------------
TYPES = (r"(?:unsigned |signed |const |struct )*(?:u?int\d*(?:_t)?|uint128_t|u?long(?:long)?|u?short|u?char|s?byte|bool|code|void|float\d*|double|undefined\d*|"
         r"size_t|ssize_t|off_t|pointer|word|dword|qword|mode_t|FILE)")
CAST = re.compile(rf"\(\s*{TYPES}(?:\s*\*+)?\s*\)(?=\s*[\w(&*~!\-\"'.])")


def count(text, registers):
    """The same counting for both. Comments, blank lines and lone braces are not lines."""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    text = re.sub(r"//[^\n]*", "", text)
    header, brace, body = text.partition("\n{\n")
    body = body if brace else text
    lines = [l.strip() for l in body.splitlines()]
    lines = [l for l in lines if l and l not in ("{", "}")]
    declared = [l for l in lines if re.fullmatch(rf"(?:{TYPES}|\w+_t) [*\s]*\w+(?:\s*\[\d+\])*(?: = in_\w+)?;", l)]
    code = [l for l in lines if l not in declared]
    joined = re.sub(r'"(?:\\.|[^"\\])*"', '""', "\n".join(code))
    return {"lines": len(code), "declarations": len(declared), "statements": joined.count(";"), "gotos": len(re.findall(r"\bgoto\b", joined)),
            "casts": len(CAST.findall(joined)), "registerUses": len(registers.findall(joined)), "registerNames": len(set(registers.findall(joined)))}


# --- Running -----------------------------------------------------------------
def patched(p, facts, symbols, address, arch):
    """A copy of the program that jumps to the slot when it enters one function."""
    image = bytearray((p / "program").read_bytes())
    low, _, offset = facts["text"]
    place = lambda a: a - low + offset  # __TEXT is mapped in one piece
    cave, slot = symbols["_harness_cave"], symbols["_harness_slot"]
    if arch == "arm64":
        jump = struct.pack("<I", 0x14000000 | (cave - address >> 2) & 0x3ffffff)
        pages = (slot >> 12) - (cave >> 12)
        code = struct.pack("<III", 0x90000010 | (pages & 3) << 29 | (pages >> 2 & 0x7ffff) << 5, 0xf9400210 | (slot & 0xfff) // 8 << 10, 0xd61f0200)
    else:
        jump = b"\xe9" + struct.pack("<i", cave - address - 5)
        code = b"\xff\x25" + struct.pack("<i", slot - cave - 6)
    image[place(address):place(address) + len(jump)] = jump
    image[place(cave):place(cave) + len(code)] = code
    out = p / f"run-{address:x}"
    out.write_bytes(image)
    out.chmod(0o755)
    need(run("codesign", "-f", "-s", "-", out))
    return out


ENTRY = {"arm64": """.globl _recovered_entry
.p2align 2
_recovered_entry: adrp x16,_recovered_calls@PAGE
 ldr x17,[x16,_recovered_calls@PAGEOFF]
 add x17,x17,#1
 str x17,[x16,_recovered_calls@PAGEOFF]
 b _recovered
.globl _recovered_calls
.zerofill __DATA,__bss,_recovered_calls,8,3
""", "x86_64": """.globl _recovered_entry
_recovered_entry: incq _recovered_calls(%rip)
 jmp _recovered
.globl _recovered_calls
.zerofill __DATA,__bss,_recovered_calls,8,3
"""}


def execute(spawn, p, program, slot="", use=""):
    try:
        r = run(spawn, p / "harness.dylib", slot, use, program, timeout=LIMIT)
        if r.returncode == 97 and r.stderr.endswith("compare: watchdog expired\n"):
            return "timeout", r.stdout, r.stderr
        return r.returncode, r.stdout, r.stderr
    except subprocess.TimeoutExpired:
        return "timeout", "", ""


def attempt(tool, spawn, p, program, slot, address, arch, expected):
    """Compile one recovered function and run the workload with it."""
    row, base = {}, p / f"{tool.name}-{address:x}"
    for n, source in enumerate(tool.sources(address)):
        file, library = base.with_suffix(f".{n}.c"), base.with_suffix(".dylib")
        file.write_text(source)
        made = run("clang", "-arch", arch, "-O1", *QUIET, "-I", HERE, "-dynamiclib", file, p / "entry.o", "-o", library)
        if made.returncode == 0:
            break
        errors = [l for l in made.stderr.splitlines() if "error:" in l or "_" in l and "referenced from" in l]
        row["error"] = re.sub(r"^.*?error: ", "", errors[0])[:160] if errors else made.stderr[-160:]
    else:
        return {**row, "compiled": False, "matched": False}
    status, output, notes = execute(spawn, p, program, slot, library)
    called = re.search(r"calls (\d+)", notes)
    same = status == 0 and output == expected
    row = {"compiled": True, "attempt": n + 1, "matched": same and bool(called) and int(called[1]) > 0}
    if not same:
        row["why"] = "timeout" if status == "timeout" else output.splitlines()[-1] if status == 3 and output else "different output" if status == 0 else f"exit {status}: {notes[-120:]}"
    return row


def main():
    tools, out = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
    sources = Path(sys.argv[sys.argv.index("--sources") + 1]).resolve() if "--sources" in sys.argv else tools / "src"
    sources.mkdir(exist_ok=True)
    fetch(sources)
    keep = Path(sys.argv[sys.argv.index("--keep") + 1]).resolve() if "--keep" in sys.argv else None
    results = {"programs": {}, "functions": []}
    with tempfile.TemporaryDirectory(prefix="ghidra-compare-") as folder, futures.ThreadPoolExecutor(8) as pool:
        work = keep or Path(folder).resolve()
        if keep:
            shutil.rmtree(keep, ignore_errors=True)
            keep.mkdir(parents=True)
        spawn = work / "spawn"
        need(run("clang", "-O1", HERE / "spawn.c", "-o", spawn))
        cases = [(l, a, o) for l in SOURCES for a in ARCHES for o in LEVELS]
        places = dict(zip(cases, pool.map(lambda c: build(work, sources, *c), cases)))
        # Ghidra uses several cores by itself.
        with futures.ThreadPoolExecutor(3) as few:
            def both(job):
                case, variant = job
                return Ghost(places[case] / variant, case[1], tools), Ghidra(places[case] / variant, case[1], tools)
            jobs = [(c, v) for c in cases for v in ("program", "bare")]
            read = dict(zip(jobs, few.map(both, jobs)))
        first = read[cases[0], "program"]
        results["versions"] = {"ghost": {"commit": os.environ.get("GHOST_TEST_COMMIT") or need(run("git", "-C", ROOT, "rev-parse", "HEAD")).strip(), "engine": first[0].report["info"]["engineRevision"],
                                         "decoder": first[0].report["info"]["decoder"], "sha256": hashlib.sha256(CLI.read_bytes()).hexdigest()},
                               "ghidra": {"version": first[1].report["ghidra"], "decompileTimeout": first[1].report["timeout"],
                                          "java": next((tools / "jdk").glob("*/Contents/Home")).parents[1].name},
                               "clang": need(run("clang", "--version")).splitlines()[0], "macOS": need(run("sw_vers", "-productVersion")).strip(),
                               "libraries": {k: {"version": v[2], "sha256": v[1]} for k, v in SOURCES.items()}}
        tests = []
        for case in cases:
            lib, arch, level = case
            p, key = places[case], "-".join(case)
            facts, symbols = truth(p), truth_symbols(p)
            found = set(facts["starts"])
            entry = {"sha256": hashlib.sha256((p / "program").read_bytes()).hexdigest(), "starts": len(found), "tools": {}}
            for variant, full in (("program", "full"), ("bare", "bare-full")):
                low, size, _, names = code_starts(p / full)
                found = set(names)
                for tool in read[case, variant]:
                    mine = {a for a in tool.starts() if low <= a < low + size}
                    entry["tools"].setdefault(tool.name, {})[variant] = {
                        "found": len(found & mine), "missed": len(found - mine), "extra": len(mine - found), "seconds": round(tool.seconds, 2),
                        "missedNames": sorted(names[a] for a in found - mine)[:20]}
            ghidra = read[case, "program"][1].report
            entry["ghidra"] = {k: ghidra[k] for k in ("language", "compiler", "loader")}
            results["programs"][key] = entry
            (p / "entry.s").write_text(ENTRY[arch])
            need(run("clang", "-arch", arch, "-c", p / "entry.s", "-o", p / "entry.o"))
            status, expected, notes = execute(spawn, p, p / "program")
            assert status == 0 and expected.count("\n") > 100, (key, status, notes, expected[-300:])
            assert execute(spawn, p, p / "program")[1] == expected, key + ": the workload is not repeatable"
            entry["workloadLines"] = expected.count("\n")
            for address, fact in sorted(facts["functions"].items()):
                if fact["name"] == "main":
                    continue
                row = {"program": key, "library": lib, "arch": arch, "level": level, "address": hex(address), **fact, "tools": {}}
                results["functions"].append(row)
                for tool in read[case, "program"]:
                    text = tool.text(address)
                    cell = row["tools"][tool.name] = {"body": text is not None}
                    if text is None:
                        f = tool.functions.get(address)
                        cell["reason"] = "start not found" if not f else (f["semantic"].get("bestEffort", {}).get("reason") if tool.name == "GHOST" else f.get("error") or "no result")
                        continue
                    unknown = tool.unknown(address)
                    cell.update(complete=not unknown, unknown=unknown, **count(text, tool.registers), **{"prototype": tool.prototype(address)}, text=text)
                    if tool.name == "GHOST":
                        cell["status"] = tool.functions[address]["semantic"]["status"]
                tests.append(pool.submit(check, spawn, p, facts, symbols, address, arch, expected, read[case, "program"], row))
        for t in tests:
            t.result()
    if "--held-out" in sys.argv:
        # Nothing about a single function leaves this process.
        out.write_text(need(run(sys.executable, HERE / "summary.py", "--totals", "-", input=json.dumps(results))))
        return
    out.write_text(json.dumps(results, indent=1) + "\n")
    print(json.dumps(results["versions"], indent=1))


def check(spawn, p, facts, symbols, address, arch, expected, both, row):
    if row["size"] < (4 if arch == "arm64" else 5):
        row["observable"] = False
        return
    program, slot = patched(p, facts, symbols, address, arch), hex(symbols["_harness_slot"])
    # A function counts only if the workload notices when it is wrong.
    row["observable"] = any(execute(spawn, p, program, slot, use)[1] != expected for use in ("one", "zero"))
    for tool in both:
        cell = row["tools"][tool.name]
        if cell["body"]:
            cell["run"] = attempt(tool, spawn, p, program, slot, address, arch, expected)
    program.unlink()


if __name__ == "__main__":
    main()
