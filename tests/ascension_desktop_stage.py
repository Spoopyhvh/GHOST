"""Prepare a separately identified, offline desktop test copy. Does not launch the app."""
import argparse
import hashlib
import json
import os
import plistlib
import shutil
import subprocess
import tempfile
from pathlib import Path


def run(*args, env=None):
    return subprocess.run([str(arg) for arg in args], env=env, check=True, capture_output=True).stdout


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def ui_text_hash(bundle):
    section = run("/usr/bin/otool", "-X", "-s", "__TEXT", "__text", bundle / "Contents/MacOS/GHOST")
    return hashlib.sha256(section).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", required=True, type=Path, help="Built 8.1 checkout")
    parser.add_argument("--evidence", required=True, type=Path, help="Directory for setup.json")
    parser.add_argument("--app", default="dist/GHOST.app", type=Path, help="Signed candidate bundle")
    args = parser.parse_args()
    source = args.app.resolve()
    metadata = plistlib.loads((source / "Contents/Info.plist").read_bytes())
    version = metadata["CFBundleShortVersionString"]
    if not version.startswith("9.0"):
        raise ValueError("Expected a 9.0 candidate")
    run("/usr/bin/codesign", "--verify", "--deep", "--strict", source)
    args.evidence.mkdir(parents=True, exist_ok=True)
    manifest = args.evidence / "setup.json"
    if manifest.exists():
        raise ValueError("Choose a new evidence directory to preserve the previous run")
    root = Path(tempfile.mkdtemp(prefix="ghost-ascension-desktop-", dir="/private/tmp"))
    registry = root / "owned-registry"
    registry.mkdir()
    (root / "owned-backup").mkdir()
    env = {**os.environ, "GHOST_STORE": str(registry), "GHOST_OFFLINE": "1"}
    old = args.baseline.resolve() / "dist/ghost-project"
    run(old, "offline", env=env)
    native = root / "Coverage-heldout.o"
    lua = root / "Lua-tuples.luac"
    run("xcrun", "clang", "-arch", "arm64", "-c", "fixtures/holdout/native_flags_and_bytes.S", "-o", native)
    shutil.copyfile("fixtures/lua-bytecode/lua-5.4.8-open-tuples.luac", lua)
    ids = [run(old, "approve", native, env=env).decode().strip(),
           run(old, "approve", lua, "lua", env=env).decode().strip()]
    assert len(set(ids)) == 2 and json.loads(run(old, "privacy", env=env))["offline"]
    owned = root / "GHOST Ascension Verification.app"
    run("/bin/cp", "-cR", source, owned)
    identifier = "studio.ghost.ascension.desktop." + root.name.rsplit("-", 1)[-1]
    metadata.update({"CFBundleIdentifier": identifier, "LSEnvironment": {"GHOST_STORE": str(registry), "GHOST_OFFLINE": "1"}})
    (owned / "Contents/Info.plist").write_bytes(plistlib.dumps(metadata))
    run("/usr/bin/codesign", "--force", "--sign", "-", owned)
    run("/usr/bin/codesign", "--verify", "--deep", "--strict", owned)
    text_digest = ui_text_hash(owned)
    assert ui_text_hash(source) == text_digest
    for relative in ["Contents/Resources/GhostCLI", "Contents/Resources/server/grant-review.mjs", "Contents/Resources/server/ghost.mjs"]:
        assert digest(source / relative) == digest(owned / relative)
    result = {"version": version, "sourceBundle": str(source), "bundle": str(owned), "bundleId": identifier,
              "root": str(root), "native": str(native), "lua": str(lua), "store": str(registry), "preexistingDecisions": ids,
              "offline": True, "uiTextSha256": text_digest,
              "releaseBinarySha256": digest(source / "Contents/MacOS/GHOST"), "testBinarySha256": digest(owned / "Contents/MacOS/GHOST")}
    manifest.write_text(json.dumps(result, indent=2) + "\n")
    print(manifest)


if __name__ == "__main__":
    main()
