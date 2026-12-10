import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeWasm, isWasm } from "../Sources/GhostWASM/analyze.mjs";

const u32 = (value) => {
  const bytes = [];
  do {
    const low = value % 128;
    value = Math.floor(value / 128);
    bytes.push(value ? low + 128 : low);
  } while (value);
  return bytes;
};
const str = (text) => {
  const bytes = Buffer.from(text);
  return [...u32(bytes.length), ...bytes];
};
const section = (id, payload) => [id, ...u32(payload.length), ...payload];
const body = (instructions) => [
  ...u32(instructions.length + 1),
  0,
  ...instructions,
];
const module = (...sections) =>
  Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sections.flat()]);
const typeSection = section(1, [2, 0x60, 1, 0x7f, 1, 0x7f, 0x60, 0, 1, 0x7e]);
const importSection = section(2, [
  2,
  ...str("lab"),
  ...str("identity"),
  0,
  0,
  ...str("lab"),
  ...str("array"),
  2,
  1,
  1,
  2,
]);
const functionSection = section(3, [2, 0, 1]);
const exportSection = section(7, [
  3,
  ...str("choose"),
  0,
  1,
  ...str("largest"),
  0,
  2,
  ...str("memory"),
  2,
  0,
]);
const maximumI64 = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00];
const chooseOps = [
  0x20, 0, 0x04, 0x7f, 0x41, 0x7f, 0x05, 0x20, 0, 0x10, 0, 0x0b, 0x0b,
];
const code = (first = chooseOps) =>
  section(10, [2, ...body(first), ...body([0x42, ...maximumI64, 0x0b])]);
const fixture = module(
  typeSection,
  importSection,
  functionSection,
  exportSection,
  code(),
);
assert(isWasm(fixture));
const analyzed = analyzeWasm(fixture);
assert.equal(analyzed.info.status, "analyzed");
assert.deepEqual(
  analyzed.imports.map((row) => [row.module, row.name, row.kind, row.index]),
  [
    ["lab", "identity", "function", 0],
    ["lab", "array", "memory", 0],
  ],
);
assert.deepEqual(
  analyzed.functions.map((fn) => fn.name),
  ["identity", "choose", "largest"],
);
assert.deepEqual(analyzed.types[1].results, ["i64"]);
assert.deepEqual(
  analyzed.exports.map((row) => row.name),
  ["choose", "largest", "memory"],
);
const choose = analyzed.functions[1];
const iff = choose.instructions.find((row) => row.mnemonic === "if");
const control = choose.cfg.edges.filter((row) => row.from === iff.address);
assert.deepEqual(
  control.map((row) => row.kind),
  ["if-true", "if-false"],
);
assert.equal(
  control[0].to,
  choose.instructions.find((row) => row.mnemonic === "i32.const").address,
);
assert.equal(control[1].to, choose.instructions[4].address);
assert.equal(
  choose.instructions.find((row) => row.mnemonic === "call").target,
  "f0",
);
assert.equal(
  choose.instructions.find((row) => row.mnemonic === "i32.const").operands[0],
  -1,
);
assert.equal(
  analyzed.functions[2].instructions[0].operands[0],
  "9223372036854775807",
);
assert.equal(analyzed.functions[2].pseudocode.status, "straight-line");
assert.match(
  analyzed.functions[2].pseudocode.lines[0].text,
  /i64.const\(9223372036854775807\)/,
);
assert.equal(choose.pseudocode.status, "unavailable");
// A self-authored (i32) -> i32 module lets the host engine independently
// validate each body and check both sides of the decompiled choice.
const choiceModule = (ops) => module(
  typeSection, section(3, [1, 0]), section(7, [1, ...str("f"), 0, 0]),
  section(10, [1, ...body([...ops, 0x0b])]),
);
const getArg = [0x20, 0], small = (n) => [0x41, n];
function verifyChoice(ops, expected, status) {
  const bytes = choiceModule(ops);
  const { f } = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  assert.deepEqual([0, 1, -1].map(x => f(x)), expected);
  const fn = analyzeWasm(bytes).functions[0];
  assert.equal(fn.pseudocode.status, status);
  for (const line of fn.pseudocode.lines) {
    const instruction = fn.instructions.find(row => row.offset === line.offset);
    assert.equal(line.operation, instruction.mnemonic);
    assert.equal(line.address, instruction.address);
  }
  return fn.pseudocode.lines.map(row => row.text);
}

// Keep 2 on the outer stack while an if expression produces a second addend.
const conditional = [
  ...small(2), ...getArg, 0x04, 0x7f,
  ...small(7), 0x05, ...small(3), 0x0b, 0x6a,
];
assert.deepEqual(verifyChoice(conditional, [5, 9, 9], "structured"), [
  "v0 = i32.const(2)", "v1 = local[0]", "if (v1 != 0) {",
  "  v3 = i32.const(7)", "  v2 = v3", "} else {",
  "  v4 = i32.const(3)", "  v2 = v4", "}",
  "v5 = i32.add(v0, v2)", "return v5",
]);
const nestedChoice = [
  ...getArg, 0x04, 0x7f, ...getArg, ...small(1), 0x46, 0x04, 0x7f,
  ...small(9), 0x05, ...small(4), 0x0b, 0x05, ...small(2), 0x0b,
];
assert(verifyChoice(nestedChoice, [2, 9, 4], "structured")
  .includes("    v6 = i32.const(9)"));
const optionalWrite = [...getArg, 0x04, 0x40, ...small(8), 0x21, 0, 0x0b, ...getArg];
assert(verifyChoice(optionalWrite, [0, 8, 8], "structured").includes("  local[0] = v1"));
for (const select of [[0x1b], [0x1c, 1, 0x7f]]) {
  const ops = [...small(7), ...small(3), ...getArg, ...select];
  assert(verifyChoice(ops, [3, 7, 7], "straight-line").includes("v3 = (v2 != 0) ? v0 : v1"));
}
for (const ops of [
  [...getArg, 0x04, 0x7f, ...small(1), 0x0b], // Missing result on the false path.
  [...getArg, 0x04, 0x7f, ...small(1), 0x05, 0x42, 1, 0x0b], // Wrong arm type.
  [...small(6), ...getArg, 0x04, 0x40, 0x1a, ...small(6), 0x0b], // Pops below arm base.
  [...small(6), ...small(7), 0x42, 1, 0x1b], // Non-i32 condition.
  [...small(6), ...small(7), ...getArg, 0x1c, 1, 0x7e], // Wrong select annotation.
]) {
  const bytes = choiceModule(ops);
  assert.equal(WebAssembly.validate(bytes), false);
  assert.deepEqual(analyzeWasm(bytes).functions[0].pseudocode, {status: "unavailable", lines: []});
}
for (const fn of analyzed.functions) {
  for (const row of fn.instructions) {
    assert.equal(fixture[row.offset], row.opcode);
    assert(row.endOffset > row.offset);
  }
}

const unsupported = analyzeWasm(
  module(
    typeSection,
    importSection,
    functionSection,
    exportSection,
    code([0xfd, 0, 0x0b]),
  ),
);
assert.equal(unsupported.info.status, "partial");
assert.equal(unsupported.functions[1].status, "partial");
assert.equal(unsupported.functions[1].cfg.status, "unavailable");
assert.equal(unsupported.functions[2].status, "decoded");
assert.match(
  unsupported.functions[1].diagnostics[0].message,
  /unsupported opcode/,
);
const before = chooseOps.slice();
before[8] = 2;
const invalidLocal = module(
  typeSection,
  importSection,
  functionSection,
  exportSection,
  code(before),
);
assert.throws(() => analyzeWasm(invalidLocal), /invalid local index/);
const invalidBranch = module(
  typeSection,
  importSection,
  functionSection,
  exportSection,
  code([0x0c, 1, 0x0b]),
);
assert.throws(() => analyzeWasm(invalidBranch), /branch depth/);
assert.throws(
  () => analyzeWasm(module(typeSection, typeSection)),
  /duplicate or out-of-order/,
);
assert.throws(
  () => analyzeWasm(module([1, 0x80, 0x80, 0x80, 0x80, 0x10])),
  /LEB128/,
);
assert.throws(() => analyzeWasm(module(section(0, [1, 0xff]))), /UTF-8/);
assert.throws(
  () => analyzeWasm(module(typeSection, importSection, functionSection)),
  /no code/,
);
assert.throws(
  () => analyzeWasm(Buffer.concat([fixture, Buffer.from([0x01, 0x0a])])),
  /declared size/,
);

const bounded = analyzeWasm(
  module(
    typeSection,
    importSection,
    functionSection,
    exportSection,
    code([...Array(8200).fill(1), 0x0b]),
  ),
);
assert.equal(bounded.info.status, "partial");
assert.equal(bounded.functions[1].instructions.length, 8192);
assert.equal(bounded.functions[1].cfg.status, "unavailable");
assert.match(bounded.functions[1].diagnostics[0].message, /instruction budget/);
const nested = analyzeWasm(
  module(
    typeSection,
    importSection,
    functionSection,
    exportSection,
    code([
      ...Array.from({ length: 130 }, () => [2, 0x40]).flat(),
      ...Array(131).fill(0x0b),
    ]),
  ),
);
assert.match(nested.functions[1].diagnostics[0].message, /nesting exceeds/);
assert.throws(
  () => analyzeWasm(Buffer.alloc(2 * 1024 * 1024 + 1)),
  /analysis limit/,
);

let mutated = 123456,
  settled = 0;
for (let i = 0; i <= fixture.length; i++) {
  try {
    const value = analyzeWasm(fixture.subarray(0, i));
    assert(["analyzed", "partial"].includes(value.info.status));
  } catch (error) {
    assert.match(error.message, /Malformed Wasm/);
  }
}
for (let i = 0; i < 128; i++) {
  mutated = (Math.imul(mutated, 1664525) + 1013904223) >>> 0;
  const input = Buffer.from(fixture);
  input[mutated % input.length] ^= 1 << ((mutated >>> 16) & 7);
  try {
    const value = analyzeWasm(input);
    assert(["analyzed", "partial"].includes(value.info.status));
  } catch (error) {
    assert.match(error.message, /Malformed Wasm|Unsupported WebAssembly/);
  }
  settled++;
}

const directory = mkdtempSync(join(tmpdir(), "ghost-wasm-"));
try {
  for (const level of ["-O0", "-O2"]) {
    const object = join(directory, level.slice(1) + ".o");
    execFileSync("clang", [
      "--target=wasm32",
      level,
      "-c",
      "fixtures/wasm_lab.c",
      "-o",
      object,
    ]);
    const data = analyzeWasm(readFileSync(object));
    const fn = data.functions.find((row) => !row.imported);
    assert.deepEqual(fn.signature.params, ["i32", "i32"]);
    assert(fn.instructions.some((row) => row.mnemonic === "i32.mul"));
    const listing = execFileSync("xcrun", ["llvm-objdump", "-d", object], {
      encoding: "utf8",
    });
    const oracle = [
      ...listing.matchAll(
        /^\s*[a-f\d]+:\s+(?:[a-f\d]{2}\s+)+\s*([a-z][.\w]*)/gm,
      ),
    ].map((row) => row[1]);
    assert.deepEqual(
      fn.instructions.map((row) => row.mnemonic),
      oracle,
    );
    if (level === "-O0") {
      assert(fn.instructions.some((row) => row.mnemonic === "i32.store"));
      assert.equal(fn.pseudocode.status, "unavailable");
    } else {
      assert.equal(fn.pseudocode.status, "straight-line");
      assert(fn.pseudocode.lines.some((row) => row.text.includes("i32.mul(")));
      assert(fn.pseudocode.lines.at(-1).text.startsWith("return "));
    }
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
console.log(
  `Passed Wasm section/import/export metadata, structured CFG, stack effects, exact i64, bounded partial decoding, ${fixture.length + 1} truncations, ${settled} mutations and two LLVM disassembly comparisons`,
);
