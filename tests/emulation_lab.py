"""Guest fixture equivalence, replay and mapping permissions."""
from importlib.util import spec_from_file_location, module_from_spec
import json
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
spec = spec_from_file_location("ghost_emu_lab", root / "Sources/GhostEMU/lab.py")
lab = module_from_spec(spec)
sys.modules[spec.name] = lab
spec.loader.exec_module(lab)
mask = (1 << 64) - 1
count = 0
with tempfile.TemporaryDirectory() as directory:
    for arch, code in lab.PROGRAMS.items():
        obj = Path(directory) / (arch + ".o")
        subprocess.run(["clang", "-arch", arch, "-c", str(root / "fixtures/emulation_lab.S"), "-o", str(obj)], check=True)
        disassembly = json.loads(subprocess.check_output([root / "dist/GhostCLI", obj], timeout=10))
        assert code.hex() == "".join(value["bytes"] for value in disassembly["instructions"])
        safety = lab.Guest(arch, 1, 2)
        scratch_register = "x2" if arch == "arm64" else "rdx"
        safety.engine.reg_write(safety.ids[scratch_register], lab.CODE)
        assert safety.run(32)["fault"]["code"] == lab.uc.UC_MEM_WRITE_PROT
        assert all(not (perms & lab.uc.UC_PROT_WRITE and perms & lab.uc.UC_PROT_EXEC)
                   for _, _, perms in safety.engine.mem_regions())
        for left in (0, 1, 15, 2**63, mask):
            for right in (0, 2, 15, 2**63, mask):
                guest = lab.Guest(arch, left, right)
                saved = guest.snapshot()
                assert guest.run(1, lab.CODE)["status"] == "breakpoint"
                before = guest.run(32, watch_region="scratch")
                assert before["status"] == "watchpoint"
                assert before["trace"][-1]["memory"][0]["access"] == "write"
                assert guest.run(1)["status"] == "step-limit"
                assert guest.run(32)["status"] == "returned"
                guest.restore(saved)
                assert guest.read_memory("scratch", 0, 8) == b"\x00" * 8
                restored = guest.run(32)
                expected = ((left + right) * 3) & mask
                assert int(restored["return"], 16) == expected
                assert int.from_bytes(guest.read_memory("scratch", 0, 8), "little") == expected
                assert len(restored["trace"]) == 9
                assert restored["trace"][:len(before["trace"])] == before["trace"]
                assert restored["mappings"][0]["permissions"] == "r-x"
                assert all("x" not in entry["permissions"] for entry in restored["mappings"][1:])
                count += 1
print(f"PASS {count} Unicorn ARM64/x86-64 fixtures with independently assembled bytes, mapped state, stepping, watchpoints and replay")
