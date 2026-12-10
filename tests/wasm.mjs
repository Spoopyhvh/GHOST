import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { Script } from "node:vm";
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
function verifyChoice(ops, expected, status, inputs = [0, 1, -1]) {
  const bytes = choiceModule(ops);
  const { f } = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  assert.deepEqual(inputs.map(x => f(x)), expected);
  const fn = analyzeWasm(bytes).functions[0];
  assert.equal(fn.pseudocode.status, status);
  for (const line of fn.pseudocode.lines) {
    const instruction = fn.instructions.find(row => row.offset === line.offset);
    assert.equal(line.operation, instruction.mnemonic);
    assert.equal(line.address, instruction.address);
  }
  const lines = fn.pseudocode.lines.map(row => row.text);
  // Execute only the scalar pseudocode for the fixed, authored fixtures passed
  // to this helper. Independent i32 operators plus a timeout catch wrong
  // branch destinations, reversed conditions and nonterminating output.
  const source = lines.join("\n");
  const locals = [...new Set(source.match(/\bv\d+\b/g))].join(", ");
  const run = new Script('(function () { "use strict"; let ' + locals + ";\n" + source + "\n})()");
  const i32 = {
    const: x => x | 0, add: (a, b) => (a + b) | 0, sub: (a, b) => (a - b) | 0,
    eq: (a, b) => Number(a === b), and: (a, b) => a & b,
  };
  for (const x of inputs)
    assert.equal(run.runInNewContext({ local: [x], i32 }, { timeout: 250 }), f(x));
  return lines;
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
// The returning arm must never assign to the result used by the surviving arm.
const early = [...getArg, 0x04, 0x7f, ...small(9), 0x0f, 0x05, ...small(3), 0x0b, ...small(1), 0x6a];
assert.deepEqual(verifyChoice(early, [4, 9, 9], "structured"), [
  "v0 = local[0]", "if (v0 != 0) {", "  v2 = i32.const(9)", "  return v2",
  "} else {", "  v3 = i32.const(3)", "  v1 = v3", "}", "v4 = i32.const(1)",
  "v5 = i32.add(v1, v4)", "return v5",
]);
const bothReturn = [...getArg, 0x04, 0x7f, ...small(9), 0x0f, 0x05, ...small(3), 0x0f, 0x0b];
assert.deepEqual(verifyChoice(bothReturn, [3, 9, 9], "structured").slice(-3),
  ["  v3 = i32.const(3)", "  return v3", "}"]);

// A taken br_if transports 6 to the block exit. Fall-through retains it for addition.
const blockValue = [0x02, 0x7f, ...small(6), ...getArg, 0x0d, 0, ...small(1), 0x6a, 0x0b];
const blockLines = verifyChoice(blockValue, [7, 6, 6], "structured");
assert.match(blockLines.join("\n"), /if \(v2 != 0\) \{\n    v0 = v1\n    break (L\d+)/);
assert.equal(blockLines.at(-1), "return v0");

// Branching to the outermost (function) label returns its signature tuple.
const functionExit = [...small(5), ...getArg, 0x0d, 0, ...small(1), 0x6a];
assert(verifyChoice(functionExit, [6, 5, 5], "structured").includes("  return v0"));
// Count down from the low two bits. Zero exits the outer block, and the
// unconditional loop branch must re-read the updated local on the next pass.
const countdown = [
  ...getArg, ...small(3), 0x71, 0x21, 0, 0x02, 0x40, 0x03, 0x40,
  ...getArg, ...small(0), 0x46, 0x0d, 1, ...getArg, ...small(1), 0x6b, 0x21, 0,
  0x0c, 0, 0x0b, 0x0b, ...getArg,
];
const loopLines = verifyChoice(countdown, [0, 0, 0], "structured");
assert(loopLines.some(line => /continue L\d+/.test(line)));
assert(loopLines.some(line => /break L\d+/.test(line)));

// A normal loop end exits, and its value flows into the surrounding expression.
const onePass = [0x03, 0x7f, ...getArg, 0x0b, ...small(1), 0x6a];
verifyChoice(onePass, [1, 2, 0], "structured");
// Jump out of an if from inside a nested block, carrying its result.
const nestedExit = [...getArg, 0x04, 0x7f, 0x02, 0x40, ...small(4), 0x0c, 1,
  0x0b, 0x00, 0x05, ...small(2), 0x0b];
verifyChoice(nestedExit, [2, 4, 4], "structured");

// Cases 0 and 2 leave the inner block, case 1 leaves the outer block, and
// case 3 and default return directly. Each target receives the same i32.
const tableValue = [
  0x02, 0x7f, 0x02, 0x7f, ...small(10), ...getArg, 0x0e, 4, 0, 1, 0, 2, 2,
  0x0b, ...small(1), 0x6a, 0x0b, ...small(2), 0x6a,
];
const tableText = verifyChoice(tableValue, [13, 12, 13, 10, 10, 10], "structured",
  [0, 1, 2, 3, 4, -1]).join("\n");
assert.match(tableText, /switch \(v\d+ >>> 0\) \{/);
assert.match(tableText, /case 0:\n\s*case 2:/);
assert.match(tableText, /case 3:\n\s*default:/);

const tableFn = analyzeWasm(choiceModule(tableValue)).functions[0];
const tableInstruction = tableFn.instructions.find(row => row.mnemonic === "br_table");
const tableEdges = tableFn.cfg.edges.filter(row => row.from === tableInstruction.address);
assert.deepEqual(tableEdges.map(row => [row.kind, row.arm]), [
  ["branch-table", 0], ["branch-table", 1], ["branch-table", 2],
  ["branch-table", 3], ["branch-table", "default"],
]);
assert.equal(tableEdges[0].to, tableEdges[2].to);
assert.notEqual(tableEdges[0].to, tableEdges[1].to);
assert.equal(tableEdges[3].to, "exit");
assert.equal(tableEdges[4].to, "exit");
for (const row of tableFn.pseudocode.lines.filter(row => /^\s*(switch|case|default)\b/.test(row.text)))
  assert.equal(row.offset, tableInstruction.offset);

const emptyTable = [...small(7), ...getArg, 0x0e, 0, 0];
const emptyTableLines = verifyChoice(emptyTable, [7, 7, 7], "structured");
assert(emptyTableLines.some(line => line.trim() === "default:"));
assert(emptyTableLines.every(line => !line.trim().startsWith("case ")));

// Decrement a positive local until case 0 exits. The default keeps looping.
const tableLoop = [
  ...getArg, ...small(3), 0x71, ...small(1), 0x6a, 0x21, 0,
  0x02, 0x40, 0x03, 0x40, ...getArg, ...small(1), 0x6b, 0x22, 0,
  0x0e, 1, 1, 0, 0x0b, 0x0b, ...getArg,
];
const tableLoopLines = verifyChoice(tableLoop, [0, 0, 0], "structured");
assert(tableLoopLines.some(line => /continue L\d+/.test(line)));
assert(tableLoopLines.some(line => /break L\d+/.test(line)));

const trappingGuard = choiceModule([...getArg, 0x04, 0x40, 0x00, 0x0b, ...small(4)]);
const trapExport = new WebAssembly.Instance(new WebAssembly.Module(trappingGuard)).exports.f;
assert.equal(trapExport(0), 4);
assert.throws(() => trapExport(1), WebAssembly.RuntimeError);
assert.deepEqual(analyzeWasm(trappingGuard).functions[0].pseudocode.lines.map(row => row.text), [
  "v0 = local[0]", "if (v0 != 0) {", "  trap()", "}", "v1 = i32.const(4)", "return v1",
]);

// A function-label branch carries *all* results, in declaration order.
const pair = module(section(1, [1, 0x60, 0, 2, 0x7f, 0x7e]), section(3, [1, 0]),
  section(7, [1, ...str("f"), 0, 0]),
  section(10, [1, ...body([...small(7), 0x42, 3, 0x0c, 0, 0x0b])]));
assert.deepEqual(new WebAssembly.Instance(new WebAssembly.Module(pair)).exports.f(), [7, 3n]);
assert.equal(analyzeWasm(pair).functions[0].pseudocode.lines.at(-1).text, "return v0, v1");
for (const ops of [
  [...getArg, 0x04, 0x40, 0x0f, 0x0b, ...small(1)], // Return has no i32 in the arm.
  [...getArg, 0x04, 0x40, ...small(1), 0x0f, 0x05, ...small(2), 0x0f, 0x0b], // Root lacks its declared result.
  [0x02, 0x7f, 0x42, 1, 0x0c, 0, 0x0b], // Wrong branch value type.
  [...getArg, 0x04, 0x7f, ...small(1), 0x0b], // Missing result on the false path.
  [...getArg, 0x04, 0x7f, ...small(1), 0x05, 0x42, 1, 0x0b], // Wrong arm type.
  [...small(6), ...getArg, 0x04, 0x40, 0x1a, ...small(6), 0x0b], // Pops below arm base.
  [...small(6), ...small(7), 0x42, 1, 0x1b], // Non-i32 condition.
  [...small(6), ...small(7), ...getArg, 0x1c, 1, 0x7e], // Wrong select annotation.
  [0x0e, 0, 0], // Missing table selector.
  [...small(7), 0x42, 1, 0x0e, 0, 0], // Non-i32 table selector.
  [...getArg, 0x0e, 0, 0], // Missing branch-table result value.
  [0x02, 0x40, ...small(7), ...getArg, 0x0e, 1, 0, 1, 0x0b, ...small(9)], // Targets disagree on arity.
  [0x02, 0x7e, 0x42, 7, ...getArg, 0x0e, 1, 0, 1, 0x0b, 0xa7], // Targets disagree on result type.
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
  `Passed Wasm metadata, structured CFG, branch, switch and loop pseudocode/runtime comparisons, typed stack effects, exact i64, bounded partial decoding, ${fixture.length + 1} truncations, ${settled} mutations and two LLVM disassembly comparisons`,
);
