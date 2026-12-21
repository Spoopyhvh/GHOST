import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { analyzeJar } from "../Sources/GhostJVM/jar.mjs";
import { analyzeJVM } from "../Sources/GhostJVM/analyze.mjs";

const sample = readFileSync("fixtures/jvm/example.jar");
const archive = await analyzeJar(sample);
assert.equal(archive.info.classCount, 2);
assert.equal(archive.info.decodedClasses, 2);
const methods = archive.functions.filter(fn => fn.name === "adjust");
assert.equal(new Set(methods.map(fn => fn.id)).size, 2);
for (const fn of methods) {
  const member = execFileSync("unzip", ["-p", "fixtures/jvm/example.jar", fn.memberPath]);
  const direct = analyzeJVM(member);
  assert.equal(fn.owner, direct.info.name);
  const original = direct.functions.find(method => method.name === "adjust");
  assert.deepEqual(fn.instructions, original.instructions);
  assert.deepEqual(fn.pseudocode, original.pseudocode);
  assert.equal(fn.pseudocode.status, "straight-line");
  assert.equal(member[fn.instructions[2].fileOffset], fn.instructions[2].opcode);

  // An early return leaves unreachable code, which has no effect to describe.
  const early = Buffer.from(member);
  early[fn.instructions[1].fileOffset] = 0xac;
  assert.deepEqual(analyzeJVM(early).functions.find(f => f.name === fn.name).pseudocode.lines.map(l => l.text), ["return arg0;"]);

  // Structurally readable bytecode may still underflow the operand stack. An unsupported method must never expose a partial translation.
  for (const [index, opcode, reason] of [
    [0, 0x00, /operand/],      // nop leaves the binary operator one operand short
    [3, 0xb1, /descriptor/],    // void return in an int method
  ]) {
    const changed = Buffer.from(member);
    changed[fn.instructions[index].fileOffset] = opcode;
    const edited = analyzeJVM(changed).functions.find(f => f.name === fn.name).pseudocode;
    assert.equal(edited.status, "unavailable");
    assert.match(edited.reason, reason);
    assert.deepEqual(edited.lines, []);
  }
}

// Keep two physical versions of the same named class and skip only the unreadable
// record. Resources, including nested archives, need no class decoding.
const mixedBytes = execFileSync("python3", ["-c", `
import io, pathlib, sys, zipfile
data = pathlib.Path("fixtures/jvm/Reading.class").read_bytes()
out = io.BytesIO()
with zipfile.ZipFile(out, "w") as z:
    z.writestr("Reading.class", data, compress_type=zipfile.ZIP_STORED)
    z.writestr("META-INF/versions/21/Reading.class", data, compress_type=zipfile.ZIP_DEFLATED)
    z.writestr("Unknown.class", data[:6] + bytes([0, 80]) + data[8:])
    z.writestr("lib/nested.jar", pathlib.Path("fixtures/jvm/example.jar").read_bytes())
sys.stdout.buffer.write(out.getvalue())
`]);
const mixed = await analyzeJar(mixedBytes);
assert.equal(mixed.info.status, "partial");
assert.equal(mixed.classes.length, 3);
assert.deepEqual(mixed.classes.map(c => c.status), ["decoded", "decoded", "unavailable"]);
assert.match(mixed.classes[2].reason, /unsupported class-file version/);
for (const member of mixed.classes.slice(0, 2)) {
  const components = mixed.recordComponents.filter(row => row.classId === member.id);
  assert.deepEqual(components.map(row => row.name), ["sequence", "labels", "samples"]);
  assert(mixed.functions.some(fn => fn.memberPath === member.path && fn.name === "labels"));
}
const corrupted = Buffer.from(mixedBytes);
const storedClass = corrupted.indexOf(readFileSync("fixtures/jvm/Reading.class"));
assert(storedClass >= 0);
corrupted[storedClass + 20] ^= 1;
const checked = await analyzeJar(corrupted);
assert.match(checked.classes[0].reason, /CRC/);
assert.equal(checked.classes[1].status, "decoded");
await assert.rejects(analyzeJar(Buffer.from("not an archive")));
console.log("JAR member identity, byte offsets, same-name methods, versioned entries, CRC and partial recovery passed");
