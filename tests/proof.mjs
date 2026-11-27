import assert from "node:assert/strict";
import {
  compareExpressions,
  exploreDecisionTree,
} from "../Sources/GhostProof/proof.mjs";

const equivalent = {
  width: 64,
  inputs: ["x", "y", "z"],
  left: ["mul", "x", ["add", "y", "z"]],
  right: ["add", ["mul", "x", "y"], ["mul", "x", "z"]],
};
assert.equal(
  (await compareExpressions(equivalent)).status,
  "proven-equivalent",
);

const different = await compareExpressions({
  width: 8,
  inputs: ["x"],
  left: ["add", "x", "0x1"],
  right: "x",
});
assert.equal(different.status, "proven-different");
const witness = different.counterexample;
assert.equal(
  parseInt(witness.left, 16),
  (parseInt(witness.inputs.x, 16) + 1) & 255,
);
assert.equal(witness.right, witness.inputs.x);

for (const [operation, expected] of [
  ["ashr", "0xc0"],
  ["lshr", "0x40"],
  ["shl", "0x0"],
]) {
  assert.equal(
    (
      await compareExpressions({
        width: 8,
        inputs: [],
        left: [operation, "0x80", "0x1"],
        right: expected,
      })
    ).status,
    "proven-equivalent",
  );
}
assert.equal(
  (
    await compareExpressions({
      width: 8,
      inputs: ["x"],
      assume: [["eq", "x", "0xff"]],
      left: ["add", "x", "0x1"],
      right: "0x0",
    })
  ).status,
  "proven-equivalent",
);
const impossible = await compareExpressions({
  width: 8,
  inputs: ["x"],
  assume: [["ult", "x", "0x0"]],
  left: "x",
  right: "x",
});
assert.equal(impossible.status, "inconclusive");
assert.match(impossible.diagnostics[0], /no inputs/);

const tree = {
  width: 8,
  inputs: ["x"],
  program: [
    "branch",
    ["slt", "x", "0x0"],
    ["return", "0x1"],
    ["branch", ["ult", "x", "0x80"], ["return", "0x2"], ["return", "0x3"]],
  ],
};
for (const strategy of ["breadth-first", "depth-first"]) {
  const paths = await exploreDecisionTree({ ...tree, strategy });
  assert.equal(paths.status, "complete-for-decision-tree");
  assert.equal(paths.pruned, 1);
  assert.equal(paths.paths.length, 2);
  for (const path of paths.paths) {
    const x = parseInt(path.example.x, 16);
    assert.equal(path.result, x >= 128 ? "0x1" : "0x2");
  }
}
assert.equal(
  (await exploreDecisionTree({ ...tree, queryBudget: 1 })).status,
  "inconclusive",
);
await assert.rejects(() =>
  compareExpressions({ ...equivalent, left: ["read_memory", "0x1"] }),
);
await assert.rejects(() =>
  compareExpressions({ width: 8, inputs: [], left: "0x100", right: "0x0" }),
);
console.log(
  "PASS Z3 64-bit proof, independent counterexample, signed shifts, assumption checks, strategy parity and exploration budget",
);
