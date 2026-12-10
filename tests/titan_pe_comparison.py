from pathlib import Path
import os
import struct
import subprocess
import tempfile
from pe_fixture import synthetic_pe

with tempfile.TemporaryDirectory() as tmp:
    directory=Path(tmp)
    snapshots=[]
    for i in range(3):
        wide=i!=2
        data=bytearray(synthetic_pe(wide))
        section=152+(240 if wide else 224)
        # The call establishes a second entry. Change its return constant and
        # rebase the candidate while retaining the caller's relative code.
        code=bytes.fromhex("e8 01 00 00 00 c3 b8")+struct.pack("<I",7+i)+bytes([0xc3])
        struct.pack_into("<IIII",data,section+8,len(code),0x1000,len(code),512)
        if i==1: struct.pack_into("<Q",data,152+24,0x180000000)
        data[512:512+len(code)]=code
        pe=directory/f"{i}.exe";pe.write_bytes(data)
        snapshot=directory/f"{i}.json"
        snapshot.write_bytes(subprocess.check_output([os.environ.get("GHOST_TEST_CLI","dist/GhostCLI"),pe]))
        snapshots.append(snapshot)
    runner=directory/"compare"
    subprocess.run(["swiftc","-module-cache-path",str(directory/"cache"),
                    "Sources/GhostUI/PEBuildComparison.swift","tests/titan_pe_comparison.swift","-o",runner],check=True)
    subprocess.run([runner,*snapshots],check=True)
