"""Local Unicorn execution of approved, straight-line Mach-O arithmetic leaf functions."""
import argparse
from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import stat
from struct import pack, unpack_from
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import image_lab as lab
sys.path.pop(0)

FILE_LIMIT = 65536
TEXT_LIMIT = 512
OPS_LIMIT = 48
KINDS = ("u64", "f64")
WORD_MASK = (1 << 64) - 1
ARM_INT = r"x(?:[0-9]|1[0-7])"
ARM_FP = r"d[0-7]"
X86_INT = r"(?:rax|rcx|rdx|rsi|r(?:8|9|10|11))"
X86_FP = r"xmm[0-7]"
NUMBER = r"(?:0x[0-9a-f]+|[0-9]+)"
RETURN_ENCODING = {"arm64": "c0035fd6", "x86_64": "c3"}


@dataclass(frozen=True)
class LeafImage:
    bytes: bytes
    entry: int
    regions: tuple
    instructions: tuple
    arch: str
    kind: str
    symbol: str


def capture(path, digest):
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("Supply the complete lowercase SHA-256 of the approved image")
    with open(path, "rb", opener=lambda name, flags: os.open(name, flags | os.O_NOFOLLOW | os.O_NONBLOCK)) as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or not 32 <= info.st_size <= FILE_LIMIT:
            raise ValueError("Choose a regular thin Mach-O image of at most 64 KiB")
        data = stream.read(FILE_LIMIT + 1)
    if len(data) != info.st_size or sha256(data).hexdigest() != digest:
        raise ValueError("Captured bytes differ from the approved identity or size")
    return data


def preflight(data, arch):
    magic, cpu, subtype, filetype, count, command_bytes, flags, _ = unpack_from("<8I", data)
    if (magic != 0xfeedfacf or cpu != lab.CPU_TYPES.get(arch) or filetype != 2 or
            subtype != {"arm64": 0, "x86_64": 3}.get(arch) or flags & 4 or
            not 1 <= count <= 16 or command_bytes > len(data) - 32):
        raise ValueError("Expected a thin, static executable for the approved CPU")
    end = 32 + command_bytes
    pos = 32
    # The linker may emit exports in DYLD_INFO_ONLY. Rebase or bind streams
    # would change the image semantics and must all be empty.
    for _ in range(count):
        if pos + 8 > end:
            raise ValueError("Truncated Mach-O command")
        cmd, size = unpack_from("<2I", data, pos)
        if size < 8 or size % 8 or pos + size > end:
            raise ValueError("Invalid Mach-O command bounds")
        if cmd == 0x19:  # LC_SEGMENT_64
            if size < 72:
                raise ValueError("Truncated segment")
            nsects = unpack_from("<I", data, pos + 64)[0]
            if nsects > 1 or size != 72 + 80 * nsects:
                raise ValueError("Unsupported segment layout")
            if nsects:
                text_size = unpack_from("<Q", data, pos + 72 + 40)[0]
                relocations = unpack_from("<I", data, pos + 72 + 60)[0]
                if not 1 <= text_size <= TEXT_LIMIT or relocations:
                    raise ValueError("Section exceeds the leaf scope or needs relocations")
        elif cmd == 0x80000022:  # LC_DYLD_INFO_ONLY
            if size != 48 or any(unpack_from("<8I", data, pos + 8)):
                raise ValueError("Dynamic binding and rebasing are unsupported")
        elif cmd == 2:  # LC_SYMTAB
            if size != 24:
                raise ValueError("Invalid symbol table command")
            symoff, nsyms, stroff, strsize = unpack_from("<4I", data, pos + 8)
            if (nsyms > 32 or strsize > 2048 or symoff + nsyms * 16 > len(data)
                    or stroff + strsize > len(data)):
                raise ValueError("Symbol table exceeds the leaf limits")
        elif cmd not in (5, 0x1b, 0x24, 0x2a, 0x32):
            raise ValueError("Mach-O command outside the static leaf contract")
        pos += size
    if pos != end:
        raise ValueError("Mach-O command table length mismatch")


def check_semantics(arch, kind, rows):
    """Require typed, defined inputs and fixed, in-object array reads only."""
    arm = arch == "arm64"
    floating = kind == "f64"
    fp = ARM_FP if arm else X86_FP
    general = ARM_INT if arm else X86_INT
    reg = fp if floating else general
    result = ("d0" if arm else "xmm0") if floating else ("x0" if arm else "rax")
    defined = {result} if floating else {("x1" if arm else "rsi")}
    pointer_live = True

    def read(reg_name):
        if reg_name not in defined:
            raise ValueError("Use of an undefined or pointer-valued data register")

    def read_array(offset, cells):
        disp = int(offset, 0) if offset else 0
        if not pointer_live or disp % 8 or disp + 8 * cells > 32:
            raise ValueError("Array read outside the four aligned input elements")

    for index, row in enumerate(rows):
        op, operands = row["mnemonic"], row["operands"]
        if index == len(rows) - 1:
            if op != "ret" or operands or row["bytes"] != RETURN_ENCODING[arch]:
                raise ValueError("Leaf must end with the unmodified ABI return")
            read(result)
            continue
        if arm:
            if op in ("ldr", "ldp"):
                targets = f"({reg}), " if op == "ldr" else f"({reg}), ({reg}), "
                match = re.fullmatch(targets + rf"\[x0(?:, #({NUMBER}))?\]", operands)
                if not match:
                    raise ValueError("Expected an aligned fixed-offset ARM array read")
                dests = match.groups()[:-1]
                if len(set(dests)) != len(dests):
                    raise ValueError("Overlapping load destinations")
                read_array(match.groups()[-1], len(dests))
            else:
                allowed = ({"fadd", "fsub", "fmul", "fdiv"} if floating else
                           {"add", "sub", "mul", "eor", "and", "orr", "madd", "msub"})
                parts = operands.split(", ")
                count = 4 if op in ("madd", "msub") else 3
                if op not in allowed or len(parts) != count or not re.fullmatch(reg, parts[0]):
                    raise ValueError("ARM operation outside the leaf subset: " + op)
                for i, src in enumerate(parts[1:]):
                    if (i == 1 and op in ("add", "sub") and
                            re.fullmatch("#" + NUMBER, src) and int(src[1:], 0) <= 4095):
                        continue
                    if not re.fullmatch(reg, src):
                        raise ValueError("Unsupported ARM arithmetic operand")
                    read(src)
                dests = parts[:1]
            if "x0" in dests:
                pointer_live = False
        else:
            allowed = ({"movsd", "addsd", "subsd", "mulsd", "divsd"} if floating else
                       {"mov", "add", "sub", "imul", "and", "or", "xor"})
            parts = operands.split(", ")
            if op not in allowed or len(parts) != 2 or not re.fullmatch(reg, parts[0]):
                raise ValueError("x86 operation outside the leaf subset: " + op)
            target, src = parts
            if op not in ("mov", "movsd"):
                read(target)
            mem = re.fullmatch(rf"qword ptr \[rdi(?: \+ ({NUMBER}))?\]", src)
            if mem:
                read_array(mem[1], 1)
            elif re.fullmatch(reg, src):
                read(src)
            elif floating or not re.fullmatch("-?" + NUMBER, src) or not -(1 << 63) <= int(src, 0) <= WORD_MASK:
                raise ValueError("Unsupported x86 arithmetic operand")
            dests = [target]
        defined.update(dests)


def admit(path, digest, arch, kind, symbol):
    if arch not in lab.CPU_TYPES or kind not in KINDS or not re.fullmatch(r"_[a-zA-Z0-9_]{1,100}", symbol):
        raise ValueError("Unsupported ISA, leaf ABI or symbol")
    data = capture(path, digest)
    preflight(data, arch)
    environment = {"PATH": "/usr/bin:/bin", "LC_ALL": "C"}
    report_bytes = lab.captured([lab.ROOT / "dist/GhostCLI", "-", "auto", "0", "128"], data, env=environment)
    report = json.loads(report_bytes)
    if (report["info"]["architecture"] != arch or report["info"]["instructionLimitReached"] or
            len(report["sections"]) != 1 or report["libraries"] or report["relocations"]):
        raise ValueError("Leaf must have one section, complete analysis, and no external dependencies")
    section = report["sections"][0]
    if section["name"] != "__text" or section["segment"] != "__TEXT" or section["permissions"] != 5:
        raise ValueError("Expected an executable __TEXT,__text leaf")
    entry = lab.symbol_address(report, symbol)
    symbol_defs = [s for s in report["symbols"] if s["kind"] == "export"]
    rows = report["instructions"]
    if (len(symbol_defs) != 1 or symbol_defs[0]["name"] != symbol or
            entry != int(section["address"], 16) or not 1 <= len(rows) <= OPS_LIMIT):
        raise ValueError("Expected one exported leaf at the start of __text")
    node = lab.ROOT / "dist/GHOST.app/Contents/Helpers/node"
    if not node.is_file():
        raise ValueError("Build the local Ghost bundle to provide its Node runtime")
    plan = json.loads(lab.captured([node, lab.ROOT / "Sources/GhostVM/fixture-plan.mjs", str(len(data))],
                                   report_bytes, env=environment))
    regions = lab.planned_mappings(plan, len(data))
    if {r.name: r.permissions for r in regions} != {"__TEXT": "r-x", "__LINKEDIT": "r--"}:
        raise ValueError("Leaf images permit only immutable text and link metadata mappings")
    text = next(r for r in regions if r.name == "__TEXT")
    address = entry
    for row in rows:
        encoding = bytes.fromhex(row["bytes"])
        offset = text.offset + address - text.start
        if (not 1 <= len(encoding) <= (4 if arch == "arm64" else 15) or
                (arch == "arm64" and len(encoding) != 4) or
                int(row["address"], 16) != address or int(row["offset"], 16) != offset or
                offset < text.offset or offset + len(encoding) > text.offset + text.backed or
                data[offset:offset + len(encoding)] != encoding):
            raise ValueError("Decoded bytes do not cover consecutive immutable image text")
        address += len(encoding)
    if address - entry != int(section["size"], 16):
        raise ValueError("Unsupported gaps or trailing bytes in __text")
    check_semantics(arch, kind, rows)
    return LeafImage(data, entry, regions, tuple((int(r["address"], 16), r["bytes"]) for r in rows),
                     arch, kind, symbol)


class LeafGuest(lab.ImageGuest):
    """The public loader admits an image once. All session inputs are 64-bit words."""
    def __init__(self, image, values, scalar):
        if not isinstance(image, LeafImage) or not isinstance(values, (tuple, list)) or len(values) != 4:
            raise ValueError("Expected an admitted image and four array elements")
        for word in (*values, scalar):
            if type(word) is not int or not 0 <= word <= WORD_MASK:
                raise ValueError("Inputs must contain 64-bit words")
            if image.kind == "f64" and (word >> 52) & 0x7ff == 0x7ff:
                raise ValueError("The binary64 input contract accepts only finite values")
        self._configure(image.arch, image, pack("<4Q", *values), scalar, leaf_kind=image.kind)

    def _memory(self, engine, operation, address, size, value, user):
        # Align runtime access with the same two objects admitted by the verifier.
        in_array = lab.HEAP <= address and address + size <= lab.HEAP + 32
        return_read = (self.arch == "x86_64" and address == lab.STACK + lab.PAGE - 8 and size == 8 and
                       engine.reg_read(self.ids["pc"]) == self.image.instructions[-1][0])
        if operation != lab.uc.UC_MEM_READ or not (in_array or return_read):
            self.fault = {"code": "leaf-access-outside-contract", "address": hex(address), "size": size}
            engine.emu_stop()
            return
        super()._memory(engine, operation, address, size, value, user)

    def _result_fields(self, state, status):
        value = int(state[self.return_reg], 16) & WORD_MASK if status == "returned" else None
        return {
            "symbol": self.image.symbol, "abi": self.image.kind,
            "result": hex(value) if value is not None else None,
            "resultEncoding": "ieee754-binary64-bits" if self.image.kind == "f64" else "unsigned-64",
            "verifiedInstructionCount": len(self.image.instructions),
            "scope": "Local approved arithmetic leaf, four immutable input words, no imports or guest OS",
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    parser.add_argument("--approve-sha256", required=True)
    parser.add_argument("--arch", required=True, choices=lab.CPU_TYPES)
    parser.add_argument("--symbol", required=True)
    parser.add_argument("--abi", choices=KINDS, required=True)
    parser.add_argument("--array", nargs=4, type=lab.unsigned, required=True)
    parser.add_argument("--scalar", type=lab.unsigned, required=True)
    parser.add_argument("--steps", type=int, default=lab.MAX_TRACE)
    parser.add_argument("--trace-limit", type=int, default=lab.MAX_TRACE)
    parser.add_argument("--timeout-ms", type=int, default=250)
    opts = parser.parse_args()
    try:
        image = admit(opts.file, opts.approve_sha256, opts.arch, opts.abi, opts.symbol)
        session = LeafGuest(image, opts.array, opts.scalar)
        result = session.run(opts.steps, trace_limit=opts.trace_limit, timeout_ms=opts.timeout_ms)
        print(json.dumps(result))
        return 0 if result["status"] in ("returned", "paused") else 1
    except (ValueError, KeyError, OSError, lab.uc.UcError, subprocess.SubprocessError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    sys.exit(main())
