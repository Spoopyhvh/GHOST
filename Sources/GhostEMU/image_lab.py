"""Load a pinned freestanding Mach-O fixture into a bounded Unicorn guest."""
import argparse
from dataclasses import dataclass
from functools import lru_cache
from hashlib import sha256
import json
from pathlib import Path
import shutil
from struct import pack, unpack, unpack_from
import subprocess
import sys
import tempfile
from threading import Event
from time import monotonic

# The launcher isolates Python from ambient paths. Import only our trusted sibling.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from lab import GuestSnapshot as Snapshot, registers, uc, unsigned
sys.path.pop(0)

ROOT = Path(__file__).resolve().parents[2]
SOURCE_HASH = "fc548cb58f082976ef16d205af2f354fdadc9d3c1b60820aa20eaf653cf9aed1"
SOURCE = ROOT / "fixtures/emulation_image.c"
PAGE = 4096
IMAGE_BUDGET = 256 * 1024
MAX_TRACE = 64
MAX_STEPS = 128
STACK = 0x700000000000
HEAP = STACK + 0x10000
RETURN = STACK + 0x20000
CPU_TYPES = {"arm64": 0x0100000C, "x86_64": 0x01000007}
INSTRUCTIONS = {
    "arm64": frozenset("ldp adrp ldr add sub mul eor stp str mov ret nop".split()),
    "x86_64": frozenset("push pop mov lea add sub imul inc xor ret nop".split()),
}
PERMISSIONS = {
    "r--": uc.UC_PROT_READ,
    "r-x": uc.UC_PROT_READ | uc.UC_PROT_EXEC,
    "rw-": uc.UC_PROT_READ | uc.UC_PROT_WRITE,
}


@dataclass(frozen=True)
class Mapping:
    name: str
    start: int
    size: int
    permissions: str
    offset: int = 0
    backed: int = 0


@dataclass(frozen=True)
class FixtureImage:
    bytes: bytes
    entry: int
    regions: tuple
    instructions: tuple
    zero_fill_probe: int


def captured(command, data=None, *, env=None):
    return subprocess.run(command, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          check=True, timeout=20, env=env).stdout


@lru_cache(maxsize=4)
def load_fixture(arch, optimization):
    if arch not in CPU_TYPES or optimization not in ("O0", "O2"):
        raise ValueError("Unsupported fixture target")
    with SOURCE.open("rb") as fixture:
        source = fixture.read(8192)
    if sha256(source).hexdigest() != SOURCE_HASH:
        raise ValueError("The repository fixture did not match its source pin")

    with tempfile.TemporaryDirectory(prefix="ghost-image-lab-") as directory:
        source_path = Path(directory) / "fixture.c"
        executable = Path(directory) / "fixture"
        source_path.write_bytes(source)
        captured([
            "/usr/bin/xcrun", "clang", "-arch", arch, "-mmacosx-version-min=14.0",
            "-" + optimization, "-ffreestanding", "-fno-builtin", "-fno-stack-protector",
            "-nostdlib", "-Wl,-static", "-Wl,-e,_ghost_adjust", "-Wl,-no_uuid",
            "-Wl,-no_fixup_chains", source_path, "-o", executable,
        ], env={"PATH": "/usr/bin:/bin", "LC_ALL": "C", "TMPDIR": directory})
        with executable.open("rb") as image:
            data = image.read(IMAGE_BUDGET + 1)
    if not 32 <= len(data) <= IMAGE_BUDGET:
        raise ValueError("The compiled fixture exceeds its image limit")
    magic, cpu, _, kind, _, _, flags = unpack_from("<7I", data)
    if magic != 0xFEEDFACF or cpu != CPU_TYPES[arch] or kind != 2 or flags & 0x4:
        raise ValueError("Expected a static 64-bit Mach-O executable for the selected CPU")

    report = captured([ROOT / "dist/GhostCLI", "-", "auto", "0", "512"], data)
    report_data = json.loads(report)
    if report_data["info"]["architecture"] != arch or report_data["info"]["instructionLimitReached"]:
        raise ValueError("The compiled fixture exceeds its instruction analysis limit")
    node = shutil.which("node")
    if not node:
        raise ValueError("The local build tools require Node to plan the fixture image")
    plan = json.loads(captured([node, ROOT / "Sources/GhostVM/fixture-plan.mjs", str(len(data))], report))
    regions = planned_mappings(plan, len(data))
    entry = symbol_address(report_data, "_ghost_adjust")
    probe = symbol_address(report_data, "_completions") + 8191 * 8
    if not any(row.permissions == "rw-" and row.start + row.backed <= probe
               and probe + 8 <= row.start + row.size for row in regions):
        raise ValueError("The fixture's zero-fill probe lacks writable image backing")

    instructions = []
    for item in report_data["instructions"]:
        address = int(item["address"], 16)
        offset = int(item["offset"], 16)
        encoding = bytes.fromhex(item["bytes"])
        if (item["mnemonic"] not in INSTRUCTIONS[arch] or not 1 <= len(encoding) <= 15 or
                not 0 <= offset <= len(data) - len(encoding) or
                data[offset:offset + len(encoding)] != encoding or
                not any(row.permissions == "r-x" and row.start <= address and
                        address + len(encoding) <= row.start + row.backed and
                        offset == row.offset + address - row.start for row in regions)):
            raise ValueError("A fixture instruction is outside the verified text subset")
        instructions.append((address, encoding.hex()))
    if not instructions or instructions[0][0] != entry or len(instructions) > MAX_STEPS:
        raise ValueError("The fixture entry point exceeds the verifier's instruction scope")
    return FixtureImage(data, entry, regions, tuple(instructions), probe)


def planned_mappings(plan, source_size):
    if (plan["status"] != "inspected" or plan["pageSize"] != PAGE or
            plan["format"] != "Mach-O 64" or plan["mappedBytes"] > IMAGE_BUDGET or
            any(plan["requirements"].values()) or len(plan["items"]) > 16):
        raise ValueError("Blocked fixture plan or unresolved executable dependencies")
    occupied = [(start - PAGE, start + 2 * PAGE) for start in (STACK, HEAP, RETURN)]
    mappings = []
    ghost_names = set()
    for row in plan["items"]:
        start, size, offset, backed = (int(row[k], 16) for k in ("address", "size", "offset", "fileSize"))
        bottom = start // PAGE * PAGE
        top = (start + size + PAGE - 1) // PAGE * PAGE
        if (not 0 <= start < start + size < 1 << 47 or
                any(a < top and bottom < b for a, b in occupied)):
            raise ValueError("The fixture overlaps a mapped range or guard reservation")
        occupied.append((bottom, top))
        if row["status"] == "reservation":
            if row["permissions"] != "---" or backed:
                raise ValueError("A reserved range cannot contain file data")
            continue
        if (row["status"] != "file-plan" or row["permissions"] not in PERMISSIONS or
                not 0 <= backed <= size <= IMAGE_BUDGET or not 0 <= offset <= source_size - backed or
                row["name"] in ghost_names):
            raise ValueError("Invalid file-backed fixture mapping")
        ghost_names.add(row["name"])
        mappings.append(Mapping(row["name"], start, size, row["permissions"], offset, backed))
    mapping_bytes = sum((row.start + row.size + PAGE - 1) // PAGE * PAGE
                        - row.start // PAGE * PAGE for row in mappings)
    if mapping_bytes > IMAGE_BUDGET:
        raise ValueError("The fixture exceeds its mapped image budget")
    return tuple(mappings)


def symbol_address(report, name):
    matches = [int(entry["address"], 16) for entry in report["symbols"] if entry["name"] == name]
    if len(matches) != 1:
        raise ValueError("Expected exactly one approved fixture symbol: " + name)
    return matches[0]


class ImageGuest:
    """One private execution of the pinned sample-adjustment program."""
    def __init__(self, arch, left, right, scale, *, optimization="O2"):
        if any(type(value) is not int or not 0 <= value < 1 << 64 for value in (left, right, scale)):
            raise ValueError("Fixture inputs must be unsigned 64-bit integers")
        self._configure(arch, load_fixture(arch, optimization), pack("<QQQ", left, right, 0), scale)

    def _configure(self, arch, image, heap_data, scalar, *, leaf_kind=None):
        self.image = image
        self.arch = arch
        self.ids, carriers, self.return_reg = registers(arch)
        target = (uc.UC_ARCH_ARM64, uc.UC_MODE_ARM) if arch == "arm64" else (uc.UC_ARCH_X86, uc.UC_MODE_64)
        self.engine = uc.Uc(*target)
        self.regions = (*self.image.regions, Mapping("stack", STACK, PAGE, "r--" if leaf_kind else "rw-"),
                        Mapping("heap", HEAP, len(heap_data) if leaf_kind else PAGE,
                                "r--" if leaf_kind else "rw-"))
        self.writable = tuple(row for row in self.regions if row.permissions == "rw-")
        for row in self.regions:
            bottom = row.start // PAGE * PAGE
            size = (row.start + row.size + PAGE - 1) // PAGE * PAGE - bottom
            self.engine.mem_map(bottom, size, uc.UC_PROT_READ | uc.UC_PROT_WRITE)
            if row.backed:
                self.engine.mem_write(row.start, self.image.bytes[row.offset:row.offset + row.backed])
            self.engine.mem_protect(bottom, size, PERMISSIONS[row.permissions])

        self.engine.mem_write(HEAP, heap_data)
        sp = STACK + PAGE
        if arch == "arm64":
            self.engine.reg_write(self.ids["x30"], RETURN)
        else:
            sp -= 8
            self.engine.mem_write(sp, pack("<Q", RETURN))
        if leaf_kind == "f64":
            scalar_reg = "q0" if arch == "arm64" else "xmm0"
            self.return_reg = scalar_reg
            self.engine.reg_write(self.ids["fp_control"], 0 if arch == "arm64" else 0x1f80)
        else:
            scalar_reg = carriers[1]
        for name, value in zip((carriers[0], scalar_reg, "pc", "sp"), (HEAP, scalar, self.image.entry, sp)):
            self.engine.reg_write(self.ids[name], value)

        self.executed = 0
        self._charged_steps = 0
        self.events = []
        self.fault = None
        self._owner = object()
        self._instructions = dict(self.image.instructions)
        self._leaf_next = None
        if leaf_kind:
            addresses = tuple(self._instructions)
            self._leaf_next = dict(zip(addresses, (*addresses[1:], RETURN)))
        self.engine.hook_add(uc.UC_HOOK_MEM_READ | uc.UC_HOOK_MEM_WRITE, self._memory)
        self.engine.hook_add(uc.UC_HOOK_MEM_INVALID, self._invalid_memory)
        self.engine.hook_add(uc.UC_HOOK_INTR, self._interrupt)

    def registers(self):
        return {name: hex(self.engine.reg_read(index)) for name, index in self.ids.items()}

    def read_memory(self, name, offset, size):
        region = next((row for row in self.regions if row.name == name), None)
        if (region is None or type(offset) is not int or type(size) is not int or
                not 0 <= offset < region.size or not 1 <= size <= min(region.size - offset, 64)):
            raise ValueError("Choose a named guest region and a bounded read")
        return bytes(self.engine.mem_read(region.start + offset, size))

    def snapshot(self):
        return Snapshot(self._owner, self.engine.context_save(),
                        tuple(bytes(self.engine.mem_read(row.start, row.size)) for row in self.writable),
                        self.executed, tuple((self.fault or {}).items()))

    def restore(self, snapshot):
        if not isinstance(snapshot, Snapshot) or snapshot.owner is not self._owner:
            raise ValueError("The snapshot belongs to a different guest")
        self.engine.context_restore(snapshot.context)
        for region, contents in zip(self.writable, snapshot.writable):
            self.engine.mem_write(region.start, contents)
        self.executed = snapshot.steps
        self.fault = dict(snapshot.fault) or None
        self.events = []

    def _interrupt(self, engine, number, _data):
        self.fault = {"code": "unsupported-interrupt", "number": number}
        engine.emu_stop()

    def _memory(self, engine, operation, address, size, _value, _data):
        if len(self.events) == 16:
            self.fault = {"code": "memory-event-budget"}
            engine.emu_stop()
            return
        region = next((row for row in self.regions
                       if row.start <= address and address + size <= row.start + row.size), None)
        # Unicorn can read rest-of-page padding. Treat it as unavailable here.
        if region is None:
            self.fault = {"code": "mapping-bounds", "address": hex(address), "size": size}
            engine.emu_stop()
            return
        self.events.append({"access": "write" if operation == uc.UC_MEM_WRITE else "read",
                            "region": region.name, "address": hex(address), "size": size})

    def _invalid_memory(self, _engine, operation, address, size, _value, _data):
        self.fault = {"code": "memory-protection", "unicornAccess": operation,
                      "address": hex(address), "size": size}
        return False

    def run(self, steps=64, *, breakpoint=None, watch=None, trace_limit=64, timeout_ms=250,
            cancel_event=None):
        if cancel_event is not None and not isinstance(cancel_event, Event):
            raise ValueError("Cancellation requires a threading.Event")
        if (type(steps) is not int or not 1 <= steps <= MAX_STEPS or
                type(trace_limit) is not int or not 0 <= trace_limit <= MAX_TRACE or
                type(timeout_ms) is not int or not 1 <= timeout_ms <= 500):
            raise ValueError("Invalid step, trace or time budget")
        if breakpoint is not None and breakpoint not in self._instructions:
            raise ValueError("Choose a compiled fixture instruction for the breakpoint")
        if watch is not None and watch not in {row.name for row in self.regions}:
            raise ValueError("Choose a mapped guest region for the watchpoint")

        deadline = monotonic() + timeout_ms / 1000
        trace = []
        truncated = False
        status = "paused"
        for _ in range(steps):
            before = self.registers()
            pc = int(before["pc"], 16)
            if self.fault or pc == RETURN:
                status = "fault" if self.fault else "returned"
                break
            if cancel_event is not None and cancel_event.is_set():
                status = "cancelled"
                break
            if self._charged_steps >= MAX_STEPS * 2:
                status = "lifetime-instruction-budget"
                break
            if pc == breakpoint:
                status = "breakpoint"
                break
            if pc not in self._instructions:
                self.fault = {"code": "unverified-instruction", "address": hex(pc)}
                status = "fault"
                break
            available = round((deadline - monotonic()) * 1_000_000)
            if available <= 0:
                status = "time-budget"
                break
            self.events = []
            self._charged_steps += 1
            try:
                self.engine.emu_start(pc, RETURN, timeout=available, count=1)
            except uc.UcError as error:
                if not self.fault:
                    self.fault = {"code": "unicorn-fault", "detail": str(error)}
            if self.fault:
                status = "fault"
                break
            if self.engine.query(uc.UC_QUERY_TIMEOUT):
                status = "time-budget"
                break
            self.executed += 1
            after = self.registers()
            if self._leaf_next is not None and int(after["pc"], 16) != self._leaf_next[pc]:
                self.fault = {"code": "unexpected-leaf-transfer", "address": before["pc"], "next": after["pc"]}
                status = "fault"
                break
            if len(trace) < trace_limit:
                trace.append({
                    "pc": before["pc"],
                    "bytes": self._instructions[pc],
                    "next": after["pc"],
                    "registers": {key: {"before": value, "after": after[key]}
                                  for key, value in before.items() if after[key] != value},
                    "memory": self.events,
                })
            else:
                truncated = True
            if int(after["pc"], 16) == RETURN:
                status = "returned"
                break
            if watch and any(event["region"] == watch for event in self.events):
                status = "watchpoint"
                break
        state = self.registers()
        return {
            **self._result_fields(state, status), "backend": "Unicorn " + uc.__version__,
            "format": "Mach-O 64", "fileSHA256": sha256(self.image.bytes).hexdigest(),
            "entry": hex(self.image.entry), "architecture": self.arch,
            "status": status, "instructionCount": self.executed, "registers": state,
            "trace": trace, "traceTruncated": truncated, "fault": dict(self.fault) if self.fault else None,
            "mappings": [{"name": row.name, "address": hex(row.start), "size": row.size,
                          "permissions": row.permissions, "fileBackedBytes": row.backed}
                         for row in self.regions],
            "bounds": {"stepLimit": steps, "traceLimit": trace_limit, "timeoutMs": timeout_ms},
        }

    def _result_fields(self, state, status):
        return {
            "fixture": "sample-adjustment/v1", "sourceSHA256": SOURCE_HASH,
            "result": state[self.return_reg] if status == "returned" else None,
            "sample": [hex(value) for value in unpack("<QQQ", self.read_memory("heap", 0, 24))],
            "scope": "Pinned freestanding fixture image with no relocations, imports or guest OS",
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("architecture", choices=CPU_TYPES)
    parser.add_argument("left", type=unsigned)
    parser.add_argument("right", type=unsigned)
    parser.add_argument("scale", type=unsigned)
    parser.add_argument("--optimization", choices=("O0", "O2"), default="O2")
    parser.add_argument("--steps", type=int, default=64)
    parser.add_argument("--trace-limit", type=int, default=64)
    parser.add_argument("--timeout-ms", type=int, default=250)
    parser.add_argument("--breakpoint", type=unsigned)
    parser.add_argument("--watch")
    parser.add_argument("--replay", action="store_true")
    args = parser.parse_args()
    try:
        guest = ImageGuest(args.architecture, args.left, args.right, args.scale,
                           optimization=args.optimization)
        initial = guest.snapshot() if args.replay else None
        options = {"breakpoint": args.breakpoint, "watch": args.watch,
                   "trace_limit": args.trace_limit, "timeout_ms": args.timeout_ms}
        result = guest.run(args.steps, **options)
        if initial is not None:
            guest.restore(initial)
            replay = guest.run(args.steps, **options)
            result["replayMatches"] = result == replay
        print(json.dumps(result))
    except subprocess.CalledProcessError as error:
        parser.error("Fixture build or analysis failed: " + error.stderr.decode("utf-8", "replace")[-500:])
    except (ValueError, OSError, uc.UcError, subprocess.TimeoutExpired) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
