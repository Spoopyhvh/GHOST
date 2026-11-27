"""Encoding and relocation assertions for disassembly-only modes."""
import json
import os
import pathlib
import struct
import subprocess

root = pathlib.Path(__file__).resolve().parents[1]
cli = os.environ.get("GHOST_TEST_CLI", str(root / "dist" / "GhostCLI"))

def decode(data, mode):
    job = subprocess.run([cli, "-", mode], input=bytes.fromhex(data) if isinstance(data, str) else data,
                         capture_output=True, check=True, timeout=5)
    return json.loads(job.stdout)

def validate(image, offsets, mnemonics, branches):
    assert [int(row["address"], 16) for row in image["instructions"]] == offsets
    assert [row["mnemonic"] for row in image["instructions"]] == mnemonics
    assert {int(row["address"], 16): int(row["target"], 16) for row in image["instructions"] if "target" in row} == branches
    assert image["instructions"][-1]["flow"] == "return"
    assert all(row["semantic"]["status"] == "unsupported" for row in image["functions"])

# A32 B imm24 and PC+8, Thumb B imm11 and PC+4, then architectural BX LR return.
validate(decode("010080e2ffffffea1eff2fe1", "arm"), [0, 4, 8], ["add", "b", "bx"], {4: 8})
validate(decode("0130ffe77047", "thumb"), [0, 2, 4], ["adds", "b", "bx"], {2: 4})
# RISC-V B and J immediates are signed byte displacements. This J gives PC-8.
raw = bytes.fromhex("130515006304b5006ff09fff67800000")
for mode in ("riscv32", "riscv64"):
    validate(decode(raw, mode), [0, 4, 8, 12], ["addi", "beq", "j", "ret"], {4: 12, 8: 0})
assert decode("0100", "riscv64")["instructions"][0]["mnemonic"] == "c.nop"

# Minimal ELF64 RISC-V image with a nonzero address to test branch normalization.
elf = bytearray(0x1c0)
elf[:7] = b"\x7fELF\x02\x01\x01"
struct.pack_into("<HHIQQQIHHHHHH", elf, 16, 2, 243, 1, 0x1000, 0, 0x100, 0,
                 64, 56, 0, 64, 3, 2)
elf[0x60:0x70] = raw
names = b"\0.text\0.shstrtab\0"
elf[0x80:0x80+len(names)] = names
struct.pack_into("<IIQQQQIIQQ", elf, 0x140, 1, 1, 6, 0x1000, 0x60, len(raw), 0, 0, 4, 0)
struct.pack_into("<IIQQQQIIQQ", elf, 0x180, 7, 3, 0, 0, 0x80, len(names), 0, 0, 1, 0)
image = decode(bytes(elf), "auto")
assert image["info"]["architecture"] == "riscv64"
validate(image, [0x1000, 0x1004, 0x1008, 0x100c],
         ["addi", "beq", "j", "ret"], {0x1004: 0x100c, 0x1008: 0x1000})
print("PASS A32, Thumb, RV32/64 raw encodings and nonzero-address RISC-V ELF64 branches")
