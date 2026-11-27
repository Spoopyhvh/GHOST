import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { runAnalysisProgram } from "../sdk/program.mjs";
import { reportExtension } from "../sdk/report.mjs";

const spec = (name) => JSON.parse(readFileSync("sdk/examples/" + name, "utf8"));
const report = (path) => JSON.parse(execFileSync("dist/GhostCLI", [path]));
const native = report("fixtures/branches-arm64");
const main = native.functions.find((item) => item.name === "_main");
const source = (group, extra = {}) => ({ group, ...extra });
const program = (selected, steps) => ({
  apiVersion: 2,
  kind: "analysis",
  id: "static-fixture",
  source: selected,
  steps,
});

const counts = runAnalysisProgram(native, spec("instruction-counts.json"));
assert(counts.rows.find((row) => row.value === "bl").count > 0);
assert.deepEqual(
  [...counts.rows.map((row) => row.count)].sort((a, b) => b - a),
  counts.rows.map((row) => row.count),
);
assert.deepEqual(
  counts.stages.map((step) => step.operation),
  ["count-by", "sort", "take"],
);
assert.equal(counts.source.observedRows, native.instructions.length);

const prior = JSON.stringify(native);
const inspect = program(source("instructions", { function: main.address }), [
  { op: "filter", field: "flow", test: "equals", value: "call" },
  { op: "project", fields: ["address", "mnemonic", "target"] },
]);
const calls = runAnalysisProgram(native, inspect);
assert.equal(calls.source.function, main.address);
assert.equal(calls.source.functionEnd, main.end);
assert(calls.rows.length >= 2);
assert(
  calls.rows.every((row) =>
    native.xrefs.some(
      (ref) =>
        ref.kind === "call" &&
        ref.from === row.address &&
        ref.to === row.target,
    ),
  ),
);
assert.equal(JSON.stringify(native), prior);

runAnalysisProgram(
  native,
  program(source("instructions"), [{ op: "take", count: 1 }]),
).columns.push("secret");
assert.throws(
  () =>
    runAnalysisProgram(
      native,
      program(source("instructions"), [{ op: "project", fields: ["secret"] }]),
    ),
  /unavailable field/,
);

const ssa = runAnalysisProgram(
  report("fixtures/joins-arm64.o"),
  spec("ssa-values.json"),
);
assert(ssa.rows.some((row) => row.op === "phi"));
assert(ssa.rows.some((row) => row.constant === 19));
assert(ssa.stages[0].inputRows >= ssa.stages[0].outputRows);
assert.equal(reportExtension(native, spec("functions.json")).apiVersion, 1);

const ordered = {
  instructions: [{ address: "0x10" }, { address: "0x4" }, { address: "0x8" }],
};
assert.deepEqual(
  runAnalysisProgram(
    ordered,
    program(source("instructions"), [
      { op: "project", fields: ["address"] },
      { op: "sort", field: "address", direction: "ascending" },
    ]),
  ).rows.map((row) => row.address),
  ["0x4", "0x8", "0x10"],
);

const long = {
  instructions: Array.from({ length: 8195 }, (_, i) => ({
    address: "0x" + i.toString(16),
    mnemonic: "nop",
  })),
};
const clipped = runAnalysisProgram(
  long,
  program(source("instructions"), [{ op: "project", fields: ["mnemonic"] }]),
);
assert.equal(clipped.source.observedRows, 8195);
assert.equal(clipped.source.clipped, true);
assert.equal(clipped.total, 8192);
assert.equal(clipped.rows.length, 256);
assert.equal(clipped.clipped, true);

const wide = { instructions: Array(256).fill({ operands: "㐀".repeat(300) }) };
assert.throws(
  () =>
    runAnalysisProgram(
      wide,
      program(source("instructions"), [
        { op: "project", fields: ["operands"] },
      ]),
    ),
  /128 KiB/,
);
const small = runAnalysisProgram(
  wide,
  program(source("instructions"), [{ op: "take", count: 1 }]),
);
assert.deepEqual(small.source.clippedFields, ["operands"]);
assert.equal(small.rows[0].operands.length, 256);

const bad = [
  [{ ...inspect, apiVersion: 1 }, /version 2/],
  [
    { ...inspect, source: { group: "instructions", path: "/dev/null" } },
    /supported source descriptor/,
  ],
  [{ ...inspect, source: source("toString") }, /Unknown program source/],
  [
    program(source("instructions", { function: "0x1" }), [
      { op: "take", count: 1 },
    ]),
    /absent/,
  ],
  [program(source("ssa"), [{ op: "take", count: 1 }]), /requires a function/],
  [
    program(source("instructions"), [{ op: "evaluate", code: "1 + 2" }]),
    /Unknown analysis program operation/,
  ],
  [
    program(source("instructions"), [
      { op: "filter", field: "mnemonic", test: "regex", value: "nop" },
    ]),
    /Unknown filter test/,
  ],
  [
    program(source("instructions"), [
      { op: "project", fields: ["mnemonic"] },
      { op: "sort", field: "target", direction: "ascending" },
    ]),
    /unavailable field/,
  ],
  [
    program(source("instructions"), [{ op: "take", count: 257 }]),
    /between 1 and 256/,
  ],
  [
    program(source("instructions"), Array(13).fill({ op: "take", count: 1 })),
    /one to twelve steps/,
  ],
];
for (const [descriptor, message] of bad)
  assert.throws(() => runAnalysisProgram(native, descriptor), message);

console.log(
  "PASS GhostScript v2 instruction/SSA reports, output and source bounds, version compatibility, and rejection of unsafe steps",
);
