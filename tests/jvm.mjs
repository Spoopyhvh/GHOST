import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeJVM, JVMClassError } from "../Sources/GhostJVM/analyze.mjs";

const fixtures = fileURLToPath(new URL("../fixtures/jvm/", import.meta.url));
let instructions = 0, rejectedPrefixes = 0, mutations = 0, oracleCases = 0;
function oracle(text) {
  const methods = [];
  let method, branch;
  for (const line of text.split("\n")) {
    if (/^  \S.*\(.*\);$/.test(line)) {
      method = { instructions: [], descriptors: [], lines: [], exceptions: [] };
      methods.push(method);
    }
    if (!method) continue;
    let match;
    if ((match = /^    descriptor: (\S+)$/.exec(line))) method.descriptors.push(match[1]);
    if ((match = /^\s+(\d+):\s+([a-z][a-z0-9_]*)\s*(.*)$/.exec(line))) {
      const [, offset, mnemonic, suffix] = match;
      const instruction = { offset: Number(offset), mnemonic };
      branch = null;
      if (mnemonic.endsWith("switch")) {
        branch = instruction;
        branch.targets = [];
      } else if (/^(?:if|goto)/.test(mnemonic)) {
        instruction.targets = [{ target: Number(suffix.trim()), match: null }];
      }
      method.instructions.push(instruction);
    } else if (branch && (match = /^\s+(-?\d+|default):\s+(\d+)$/.exec(line))) {
      const [, value, target] = match;
      const edge = { target: Number(target), match: value === "default" ? null : Number(value) };
      if (edge.match === null) branch.targets.unshift(edge);
      else branch.targets.push(edge);
    } else if ((match = /^\s+line (\d+): (\d+)$/.exec(line))) {
      method.lines.push({ line: Number(match[1]), offset: Number(match[2]) });
    } else if ((match = /^\s+(\d+)\s+(\d+)\s+(\d+)\s+(?:Class (\S+)|any)$/.exec(line))) {
      const [, start, end, handler, type] = match;
      method.exceptions.push({ start: Number(start), end: Number(end), handler: Number(handler), catchType: type ?? null });
    }
  }
  return methods;
}

function differential(bytes, text, version) {
  const result = analyzeJVM(bytes), expected = oracle(text);
  assert.equal(result.info.version, version);
  assert.equal(result.functions.length, expected.length);
  for (const [index, method] of result.functions.entries()) {
    const observed = expected[index];
    assert.deepEqual(observed.descriptors, [method.descriptor]);
    assert.deepEqual(method.instructions.map(({ offset, mnemonic, targets }) =>
      ({ offset, mnemonic, ...(targets ? { targets } : {}) })), observed.instructions);
    assert.deepEqual(method.sourceLines, observed.lines);
    assert.deepEqual(method.exceptions, observed.exceptions);
    for (const instruction of method.instructions) {
      assert.equal(instruction.fileOffset, method.codeFileOffset + instruction.offset);
      assert.equal(bytes[instruction.fileOffset], instruction.opcode);
    }
    const nodeById = new Map(method.cfg.nodes.map((node) => [node.id, node]));
    for (const edge of method.cfg.edges) {
      assert(nodeById.has(edge.from) && nodeById.has(edge.to));
      if (edge.kind === "exception") assert.equal(edge.confidence, "possible");
    }
    instructions += method.instructions.length;
  }
  oracleCases++;
  return result;
}

function verifyScopeConstants(result) {
  // Corresponding payloads in `javap -v -p Scope` for both class-file versions.
  const expected = [
    { name: "TAG", kind: "long", value: "283686952306183" },
    { name: "FACTOR", kind: "double", bits: "3ffc000000000000" },
    { name: "LABEL", kind: "string", value: "Ghost\0👻" },
  ];
  assert.deepEqual(result.fields.map(({ name, constantValue }) => {
    const { index, ...literal } = constantValue ?? {};
    const constant = result.constants.find((item) => item.index === index);
    assert.equal(constant?.kind, literal.kind);
    return { name, ...literal };
  }), expected);
}

let random = 0x14c5f7ac;
function next() {
  random = (Math.imul(random, 1_664_525) + 1_013_904_223) >>> 0;
  return random;
}

for (const version of ["8", "17"]) {
  const bytes = readFileSync(join(fixtures, "scope" + version + ".class"));
  const result = differential(bytes, readFileSync(join(fixtures, "scope" + version + ".javap.txt"), "utf8"), version);
  verifyScopeConstants(result);
  assert(result.constants.some((entry) => entry.value === "Ghost\0👻"));
  assert(result.constants.some((entry) => entry.kind === "double" && entry.bits === "3ffc000000000000"));
  assert(result.constants.some((entry) => entry.kind === "long" && entry.value === "283686952306183"));
  assert.deepEqual(result.functions.find((method) => method.name === "guarded").signature.parameters, ["[I", "I"]);
  assert(result.functions.find((method) => method.name === "guarded").locals.some((local) =>
    local.name === "values" && local.slot === 0 && local.descriptor === "[I"));
  const dense = result.functions.find((method) => method.name === "dense");
  const switchRow = dense.instructions.find((instruction) => instruction.mnemonic === "tableswitch");
  const badBranch = Buffer.from(bytes);
  badBranch.writeInt32BE(1, switchRow.fileOffset + 3);
  assert.throws(() => analyzeJVM(badBranch), /branch outside instruction boundaries/);
  const [tag, factor] = result.fields;
  assert.deepEqual(tag.attributes, ["ConstantValue"]);
  const badConstant = Buffer.from(bytes);
  // field_info header (8 bytes), then attribute_info header (6 bytes).
  badConstant.writeUInt16BE(factor.constantValue.index, tag.fileOffset + 14);
  assert.throws(() => analyzeJVM(badConstant), /invalid constant-pool reference/);
  for (let n = 0; n < bytes.length; n++) {
    assert.throws(() => analyzeJVM(bytes.subarray(0, n)), JVMClassError);
    rejectedPrefixes++;
  }
  for (let n = 0; n < 150; n++) {
    const damaged = Buffer.from(bytes);
    damaged[next() % damaged.length] ^= 1 << (next() % 8);
    try {
      JSON.stringify(analyzeJVM(damaged));
    } catch (error) {
      assert(error instanceof JVMClassError, String(error));
    }
    mutations++;
  }
}

const recordBytes = readFileSync(join(fixtures, "Reading.class"));
const record = analyzeJVM(recordBytes);
assert.equal(record.info.version, "21");
assert.deepEqual(record.recordComponents.map(c => [c.name, c.type, c.descriptor, c.genericSignature]), [
  ["sequence", "int", "I", undefined],
  ["labels", "java.util.List", "Ljava/util/List;", "Ljava/util/List<Ljava/lang/String;>;"],
  ["samples", "double[]", "[D", undefined],
]);
for (const component of record.recordComponents) {
  const nameIndex = recordBytes.readUInt16BE(component.fileOffset);
  assert.equal(record.constants.find(c => c.index === nameIndex).value, component.name);
}
for (const [major, minor] of [[44, 0], [66, 0], [65, 65535], [56, 3]]) {
  const other = Buffer.from(recordBytes);
  other.writeUInt16BE(minor, 4);
  other.writeUInt16BE(major, 6);
  assert.throws(() => analyzeJVM(other), /unsupported class-file version/);
}

// Class files before Java 7 may still use subroutines, which keep the rest readable.
{
  const old = Buffer.from(readFileSync(join(fixtures, "IntegerMath.class")));
  old.writeUInt16BE(3, 4);
  old.writeUInt16BE(45, 6);
  const report = analyzeJVM(old);
  assert.equal(report.info.version, "1");
  const branch = report.functions.find(fn => fn.name === "branch"), test = branch.instructions.find(row => row.mnemonic.startsWith("if"));
  old[test.fileOffset] = 0xa8; // jsr
  const changed = analyzeJVM(old).functions.find(fn => fn.name === "branch");
  assert.equal(changed.instructions[test.index].mnemonic, "jsr");
  assert(changed.cfg.edges.some(edge => edge.kind === "subroutine-return" && edge.confidence === "possible"));
  assert.equal(changed.pseudocode.status, "unavailable");
  assert.deepEqual(changed.pseudocode.lines, []);
  old.writeUInt16BE(0, 4);
  old.writeUInt16BE(51, 6);
  assert.throws(() => analyzeJVM(old), /obsolete subroutine/);
}

if (process.env.GHOST_JDK17) {
  const dir = mkdtempSync(join(tmpdir(), "ghost-jvm-test-"));
  function tool(name, args) {
    // javap otherwise prints "?" for non-ASCII text outside a UTF-8 locale.
    const encoding = name === "javap" ? ["-J-Dstdout.encoding=UTF-8", "-J-Dfile.encoding=UTF-8"] : [];
    const result = spawnSync(join(process.env.GHOST_JDK17, "bin", name), [...encoding, ...args],
      { encoding: "utf8", timeout: 30000 });
    assert.equal(result.status, 0, result.stderr || String(result.error));
    return result.stdout;
  }
  try {
    const variables = Array.from({ length: 258 }, (_, index) => "v" + index);
    const declarations = variables.map((name, index) => "int " + name + " = input + " + index + ";");
    const wide = join(dir, "WideFixture.java");
    writeFileSync(wide, [
      "class WideFixture { static int sum(int input) {",
      ...declarations,
      "if (input > 0) v257++;",
      "return " + variables.join(" + ") + "; } }",
    ].join("\n"));
    const compiler = /javac (\d+)/.exec(tool("javac", ["-version"]));
    assert(compiler, "Expected a javac version number");
    for (let release = 8; release <= Math.min(21, Number(compiler[1])); release++) {
      if (release === 8 || release === 17) continue; // Covered below with the wide-local fixture.
      const version = String(release);
      tool("javac", ["-g", "--release", version, "-d", dir, join(fixtures, "Scope.java")]);
      const file = join(dir, "Scope.class");
      differential(readFileSync(file), tool("javap", ["-c", "-p", "-s", "-l", file]), version);
    }
    const verboseRecord = tool("javap", ["-v", "-p", join(fixtures, "Reading.class")]);
    assert.match(verboseRecord, /Record:\s+int sequence;\s+descriptor: I/);
    assert.match(verboseRecord, /java\.util\.List<java\.lang\.String> labels;/);
    assert.match(verboseRecord, /double\[\] samples;\s+descriptor: \[D/);
    for (const version of ["8", "17"]) {
      tool("javac", ["-g", "--release", version, "-d", dir, join(fixtures, "Scope.java"), wide]);
      for (const name of ["Scope", "WideFixture"]) {
        const classFile = join(dir, name + ".class");
        const result = differential(readFileSync(classFile), tool("javap", ["-c", "-p", "-s", "-l", classFile]), version);
        if (name === "Scope") {
          verifyScopeConstants(result);
          const verbose = tool("javap", ["-v", "-p", classFile]);
          assert.match(verbose, /\blong TAG;\n[^\n]*\n[^\n]*\n\s+ConstantValue: long 283686952306183l\b/);
          assert.match(verbose, /\bdouble FACTOR;\n[^\n]*\n[^\n]*\n\s+ConstantValue: double 1\.75d\b/);
          assert.match(verbose, /\bString LABEL;\n[^\n]*\n[^\n]*\n\s+ConstantValue: String Ghost\\u0000👻/);
        } else {
          const method = result.functions.find((fn) => fn.name === "sum");
          assert(method.instructions.some((row) => row.mnemonic === "iinc_w" && row.operands[0] === 258));
        }
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
assert.throws(() => analyzeJVM(Buffer.alloc(2 * 1024 * 1024 + 1)), /input budget/);
console.log("GhostJVM:", oracleCases, "javap class cases,", instructions, "instruction records,",
  rejectedPrefixes, "rejected prefixes,", mutations, "handled deterministic mutations");
