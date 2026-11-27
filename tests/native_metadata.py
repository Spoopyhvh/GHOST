"""Verify metadata against compiled Objective-C bytes and loader offsets."""
import json
import os
from pathlib import Path
import struct
import subprocess
from tempfile import TemporaryDirectory

root = Path(__file__).resolve().parents[1]
cli = os.environ.get("GHOST_TEST_CLI", str(root / "dist/GhostCLI"))


def run(*args):
    return subprocess.run(args, check=True, timeout=60, capture_output=True).stdout


with TemporaryDirectory() as temp:
    directory = Path(temp)
    source = root / "fixtures/native_metadata.m"
    image = directory / "metadata"
    run("clang", "-arch", "arm64", "-fobjc-arc", "-Wl,-fixup_chains",
        source, "-lobjc", "-o", image)
    raw = image.read_bytes()
    report = json.loads(run(cli, image))
    metadata = report["metadata"]
    assert metadata["status"] == "observed"
    assert any(section["kind"] == "unwind" for section in metadata["sections"])
    assert metadata["malformedOrOverlongStrings"] == 0
    for collection, name in [
        ("selectors", "sum:with:"), ("classNames", "GhostMetadataFixture")
    ]:
        marker = next(item for item in metadata[collection] if item["name"] == name)
        start = int(marker["offset"], 16)
        assert raw[start:start + len(name) + 1] == name.encode() + b"\0"
        section = next(s for s in report["sections"] if s["name"] == marker["section"])
        assert int(marker["address"], 16) == (
            int(section["address"], 16) + start - int(section["offset"], 16)
        )

    chain = next(command for command in metadata["linkedit"]
                 if command["name"] == "LC_DYLD_CHAINED_FIXUPS")
    assert chain["status"] == "header decoded"
    header = int(chain["offset"], 16)
    assert chain["header"]["version"] == 0
    assert chain["header"]["importCount"] == struct.unpack_from("<I", raw, header + 16)[0]
    modified = bytearray(raw)
    struct.pack_into("<I", modified, header + 4, 0xffffffff)
    bad = directory / "invalid-fixups"
    bad.write_bytes(modified)
    changed = json.loads(run(cli, bad))["metadata"]
    assert any(command["status"] == "malformed header offsets"
               for command in changed["linkedit"])

    intel = directory / "metadata-x86"
    run("clang", "-arch", "x86_64", "-fobjc-arc", source, "-o", intel)
    fat = directory / "metadata-universal"
    run("lipo", "-create", image, intel, "-output", fat)
    fat_bytes = fat.read_bytes()
    for slice_index in (0, 1):
        fat_report = json.loads(run(cli, fat, "auto", str(slice_index)))
        assert int(fat_report["info"]["sliceOffset"], 16) > 0
        selector = next(item for item in fat_report["metadata"]["selectors"]
                        if item["name"] == "sum:with:")
        offset = int(selector["offset"], 16)
        assert fat_bytes[offset:offset + 10] == b"sum:with:\0"

    swift = directory / "Probe.swift"
    swift.write_text("public struct Probe { public let value: Int }\n")
    dylib = directory / "libProbe.dylib"
    run("xcrun", "swiftc", "-emit-library", swift, "-o", dylib)
    metadata = json.loads(run(cli, dylib))["metadata"]
    assert any(section["kind"] == "swift" and section["name"] == "__swift5_types"
               for section in metadata["sections"])

print("PASS Objective-C selectors/class-name byte offsets, universal slices, Swift types, unwind sections and chained-fixups headers")
