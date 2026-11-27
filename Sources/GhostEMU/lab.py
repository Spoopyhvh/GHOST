"""Isolated Unicorn guest for the two self-authored GHOST arithmetic fixtures."""
import argparse
import json
import re
from dataclasses import dataclass

try:
    import unicorn as uc
    from unicorn import arm64_const as arm, x86_const as x86
except ImportError:
    raise SystemExit("The optional CPU lab needs Unicorn 2.1.4. Run scripts/install-emulation-lab.sh.")

CODE = 0x100000
STACK = 0x200000
SCRATCH = 0x300000
EXIT = 0x400000
PAGE = 4096
MAX_STEPS = 64
PROGRAMS = {
    "arm64": bytes.fromhex("ff4300d10000018be00700f9e30740f96004038b400000f9400040f9ff430091c0035fd6"),
    "x86_64": bytes.fromhex("4883ec10488d043748890424488b0c24488d0449488902488b024883c410c3"),
}


@dataclass(frozen=True)
class Region:
    name: str
    start: int
    permissions: str


REGIONS = (Region("text", CODE, "r-x"), Region("stack", STACK, "rw-"),
           Region("scratch", SCRATCH, "rw-"))


def registers(arch):
    if arch == "arm64":
        return {
            **{f"x{i}": getattr(arm, f"UC_ARM64_REG_X{i}") for i in range(31)},
            **{f"q{i}": getattr(arm, f"UC_ARM64_REG_Q{i}") for i in range(32)},
            "pc": arm.UC_ARM64_REG_PC, "sp": arm.UC_ARM64_REG_SP,
            "flags": arm.UC_ARM64_REG_NZCV, "fp_control": arm.UC_ARM64_REG_FPCR,
        }, ("x0", "x1", "x2"), "x0"
    general = ("rax", "rbx", "rcx", "rdx", "rsi", "rdi", "rbp", *(f"r{i}" for i in range(8, 16)))
    return {
        **{name: getattr(x86, "UC_X86_REG_" + name.upper()) for name in general},
        **{f"xmm{i}": getattr(x86, f"UC_X86_REG_XMM{i}") for i in range(16)},
        "pc": x86.UC_X86_REG_RIP, "sp": x86.UC_X86_REG_RSP,
        "flags": x86.UC_X86_REG_EFLAGS, "fp_control": x86.UC_X86_REG_MXCSR,
    }, ("rdi", "rsi", "rdx"), "rax"


@dataclass(frozen=True)
class GuestSnapshot:
    owner: object
    context: object
    writable: tuple
    steps: int
    fault: tuple = ()


class Guest:
    def __init__(self, arch, left, right):
        if arch not in PROGRAMS or any(type(value) is not int or not 0 <= value < 1 << 64
                                       for value in (left, right)):
            raise ValueError("Expected a built-in architecture and 64-bit unsigned inputs")
        self.arch = arch
        self.ids, carriers, self.return_reg = registers(arch)
        self.engine = uc.Uc(uc.UC_ARCH_ARM64, uc.UC_MODE_ARM) if arch == "arm64" else uc.Uc(
            uc.UC_ARCH_X86, uc.UC_MODE_64
        )
        for region in REGIONS:
            self.engine.mem_map(region.start, PAGE, uc.UC_PROT_READ | uc.UC_PROT_WRITE)
        self.engine.mem_write(CODE, PROGRAMS[arch])
        self.engine.mem_protect(CODE, PAGE, uc.UC_PROT_READ | uc.UC_PROT_EXEC)
        sp = STACK + PAGE
        if arch == "arm64":
            self.engine.reg_write(self.ids["x30"], EXIT)
        else:
            sp -= 8
            self.engine.mem_write(sp, EXIT.to_bytes(8, "little"))
        for key, value in zip((*carriers, "pc", "sp"), (left, right, SCRATCH, CODE, sp)):
            self.engine.reg_write(self.ids[key], value)
        self.executed = 0
        self._charged_steps = 0
        self._owner = object()
        self.events = []
        self.fault = None
        self.engine.hook_add(uc.UC_HOOK_MEM_READ | uc.UC_HOOK_MEM_WRITE, self.memory)
        self.engine.hook_add(uc.UC_HOOK_MEM_INVALID, self.invalid_memory)

    def read_registers(self):
        return {name: hex(self.engine.reg_read(reg)) for name, reg in self.ids.items()}

    def read_memory(self, name, offset, size):
        region = next((entry for entry in REGIONS if entry.name == name), None)
        if region is None or not 0 <= offset < PAGE or not 1 <= size <= min(PAGE - offset, 64):
            raise ValueError("Expected a named mapped region and a bounded range")
        return bytes(self.engine.mem_read(region.start + offset, size))

    def memory(self, _engine, operation, address, size, value, _user):
        region = next((entry.name for entry in REGIONS
                       if entry.start <= address and address + size <= entry.start + PAGE), None)
        self.events.append({
            "access": "write" if operation == uc.UC_MEM_WRITE else "read",
            "region": region, "address": hex(address), "size": size,
            **({"value": hex(value & ((1 << (8 * size)) - 1))}
               if operation == uc.UC_MEM_WRITE else {}),
        })

    def invalid_memory(self, _engine, operation, address, size, _value, _user):
        self.fault = {"code": operation, "address": hex(address), "size": size}
        return False

    def snapshot(self):
        memory = tuple(bytes(self.engine.mem_read(start, PAGE)) for start in (STACK, SCRATCH))
        return GuestSnapshot(self._owner, self.engine.context_save(), memory,
                             self.executed, tuple((self.fault or {}).items()))

    def restore(self, state):
        if not isinstance(state, GuestSnapshot) or state.owner is not self._owner:
            raise ValueError("The snapshot belongs to a different guest")
        self.engine.context_restore(state.context)
        for start, data in zip((STACK, SCRATCH), state.writable):
            self.engine.mem_write(start, data)
        self.executed = state.steps
        self.fault = dict(state.fault) or None
        self.events = []

    def run(self, steps, break_pc=None, watch_region=None):
        if type(steps) is not int or not 1 <= steps <= MAX_STEPS:
            raise ValueError("Step budget is between 1 and 64")
        trace = []
        status = "step-limit"
        for _ in range(steps):
            before = self.read_registers()
            pc = int(before["pc"], 16)
            if self.fault:
                status = "fault"
                break
            if pc == EXIT:
                status = "returned"
                break
            if self._charged_steps >= MAX_STEPS:
                status = "lifetime-instruction-budget"
                break
            if pc == break_pc:
                status = "breakpoint"
                break
            if not CODE <= pc < CODE + len(PROGRAMS[self.arch]):
                status = "invalid-guest-pc"
                break
            self.events = []
            self._charged_steps += 1
            try:
                self.engine.emu_start(pc, EXIT, timeout=50_000, count=1)
            except uc.UcError as error:
                self.fault = self.fault or {"message": str(error)}
                status = "fault"
                break
            if self.engine.query(uc.UC_QUERY_TIMEOUT):
                status = "time-budget"
                break
            self.executed += 1
            after = self.read_registers()
            trace.append({"pc": before["pc"], "next": after["pc"], "memory": self.events,
                          "registers": {key: {"before": value, "after": after[key]}
                                        for key, value in before.items() if after[key] != value}})
            if int(after["pc"], 16) == EXIT:
                status = "returned"
                break
            if watch_region and any(event["region"] == watch_region for event in self.events):
                status = "watchpoint"
                break
        registers_after = self.read_registers()
        if int(registers_after["pc"], 16) == EXIT:
            status = "returned"
        return {
            "backend": "Unicorn " + uc.__version__, "architecture": self.arch,
            "status": status, "registers": registers_after, "trace": trace,
            "executed": self.executed, "fault": dict(self.fault) if self.fault else None,
            "return": registers_after[self.return_reg] if status == "returned" else None,
            "mappings": [{"name": r.name, "address": hex(r.start), "size": PAGE, "permissions": r.permissions}
                         for r in REGIONS],
            "scope": "Bundled closed arithmetic fixture. No imported executable or guest OS.",
        }


def unsigned(text):
    if not re.fullmatch(r"0x[0-9a-f]{1,16}", text, re.IGNORECASE):
        raise argparse.ArgumentTypeError("use unsigned hex with a 0x prefix, at most 16 digits")
    return int(text, 16)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("architecture", choices=list(PROGRAMS))
    parser.add_argument("left", type=unsigned)
    parser.add_argument("right", type=unsigned)
    parser.add_argument("--steps", type=int, default=MAX_STEPS)
    parser.add_argument("--break-pc", type=unsigned)
    parser.add_argument("--watch", choices=["stack", "scratch"])
    args = parser.parse_args()
    try:
        guest = Guest(args.architecture, args.left, args.right)
        print(json.dumps(guest.run(args.steps, args.break_pc, args.watch)))
    except (ValueError, uc.UcError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
