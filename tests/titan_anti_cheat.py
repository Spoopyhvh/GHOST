"""Verify static import evidence, coordinates, artifact identity and negative controls."""
import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
import tempfile

from pe_fixture import synthetic_pe

def sample(wide):
    image=bytearray(synthetic_pe(wide))+bytearray(2048)
    opt=152
    second=opt+(240 if wide else 224)+40
    struct.pack_into("<H",image,134,2)
    image[second:second+6]=b".idata"
    struct.pack_into("<IIII",image,second+8,2048,0x2000,2048,1024)
    struct.pack_into("<I",image,second+36,0x40000040)
    dirs=112 if wide else 96
    struct.pack_into("<I",image,opt+dirs-4,2)
    struct.pack_into("<II",image,opt+dirs+8,0x2000,80)
    word=8 if wide else 4
    pos=350
    def put(data):
        nonlocal pos
        here=pos
        image[1024+pos:1024+pos+len(data)]=data
        pos+=len(data)
        return 0x2000+here
    for i,(dll,names) in enumerate([(b"KeRnEl32.DLL",[b"ReadProcessMemory",b"CloseHandle",None]),
                                    (b"CUSTOM.dll",[b"ReadProcessMemory"]), (b"USER32.dll",[b"SendInput"])]):
        dll_rva=put(dll+b"\0")
        entries=[1<<(word*8-1)|7 if name is None else put(b"\0\0"+name+b"\0") for name in names]
        array=b"".join(e.to_bytes(word,"little") for e in entries+[0])
        table=put(array)
        struct.pack_into("<IIIII",image,1024+20*i,table,0,0,dll_rva,table)
    put(b"OpenProcess\0")
    return bytes(image)

with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp)
    cli=Path(os.environ.get("GHOST_TEST_CLI","dist/GhostCLI")).resolve()
    swift=root/"main.swift"
    swift.write_text("""
import Foundation
import SwiftUI
typealias FieldState<Value> = SwiftUI.State<Value>
struct Snapshot: Decodable { let antiCheatTriage: AntiCheatTriage }
let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let snapshot = try JSONDecoder().decode(Snapshot.self, from: data)
try snapshot.antiCheatTriage.export(to: URL(fileURLWithPath: CommandLine.arguments[2]))
""")
    exporter=root/"export"
    subprocess.run(["swiftc","-module-cache-path",str(root/"cache"),"Sources/GhostUI/AntiCheatTriage.swift",swift,"-o",exporter],check=True)
    for wide in (False,True):
        file=root/"fixture.exe"
        for data,expected in [(sample(wide),2),(synthetic_pe(wide),0)]:
            file.write_bytes(data)
            raw=subprocess.check_output([cli,file])
            r=json.loads(raw)["antiCheatTriage"]
            snapshot=root/"analysis.json"
            snapshot.write_bytes(raw)
            exported=root/"evidence.json"
            subprocess.run([exporter,snapshot,exported],check=True)
            assert json.loads(exported.read_bytes())==r
            assert r["sha256"]==hashlib.sha256(data).hexdigest()
            assert len(r["findings"])==expected
            if expected:
                assert (r["importCount"],r["ordinalCount"])==(5,1)
                assert {x["symbol"] for x in r["findings"]}=={"ReadProcessMemory","SendInput"}
                for x in r["findings"]:
                    offset=int(x["address"],16)-(0x140000000 if wide else 0x400000)-0x2000+1024
                    assert data[offset:].split(b"\0",1)[0].decode()==x["symbol"]
        # Synthetic section layouts with independently known Shannon entropy.
        for payload,entropy in [(bytes(4096),0.0),(bytes(range(256))*16,8.0)]:
            image=bytearray(synthetic_pe(wide)[:512])+payload
            section=152+(240 if wide else 224)
            struct.pack_into("<IIII",image,section+8,8192,0x1000,len(payload),512)
            struct.pack_into("<I",image,152+16,0x2000)
            file.write_bytes(image)
            evidence=json.loads(subprocess.check_output([cli,file]))["antiCheatTriage"]["visibility"]
            assert evidence["executableFileBytes"]==4096 and evidence["executableVirtualBytes"]==8192
            assert "zero-filled" in evidence["entryPoint"]
            sample_row=evidence["entropySamples"][0]
            assert sample_row["bitsPerByte"]==entropy and sample_row["sampledBytes"]==4096
print("PASS PE32/PE32+ hashes, import addresses, ordinal counts, lookalike DLLs, embedded strings and empty reports")
