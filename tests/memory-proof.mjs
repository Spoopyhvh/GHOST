import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { compareMemory } from "../Sources/GhostProof/memory.mjs";
import { memoryProofOutputSchema } from "../Sources/GhostProof/memory-schema.mjs";

const fixture = JSON.parse(
  readFileSync(
    new URL("../fixtures/proof/memory-disjoint.json", import.meta.url),
  ),
);
const schema = memoryProofOutputSchema(z);
async function proof(spec, status) {
  const result = await compareMemory(spec);
  schema.parse(result);
  assert.equal(result.status, status, JSON.stringify(result.diagnostics));
  return result;
}
const equivalent = await proof(fixture, "proven-equivalent");
assert.equal(equivalent.aliases[0].status, "disjoint");

const maybeAlias = await proof(
  {
    ...fixture,
    assume: fixture.assume.slice(0, 2),
    arrays: { data: 4, other: 4 },
    aliases: [
      ...fixture.aliases,
      {
        left: { object: "data", index: "i" },
        right: { object: "data", index: "i" },
      },
      {
        left: { object: "data", index: "i" },
        right: { object: "other", index: "i" },
      },
    ],
  },
  "proven-different",
);
assert.deepEqual(
  maybeAlias.aliases.map(({ status }) => status),
  ["may-alias", "must-alias", "disjoint"],
);

// Independent reference for the returned witness. These direct indexed writes
// do not go through either solver lowering or the engine's concrete evaluator.
const { inputs, arrays, left, right, differences, replayVerified } =
  maybeAlias.counterexample;
const a = Array.from(arrays.data);
const b = Array.from(arrays.data);
const i = Number(inputs.i);
const j = Number(inputs.j);
a[i] = inputs.x;
a[j] = inputs.y;
b[j] = inputs.y;
b[i] = inputs.x;
assert.deepEqual(left.memory.data, a);
assert.deepEqual(right.memory.data, b);
assert.equal(i, j);
assert.notEqual(inputs.x, inputs.y);
assert.deepEqual(differences, [
  { kind: "memory", port: "data", index: i, left: a[i], right: b[i] },
]);
assert.equal(replayVerified, true);

const unproved = await proof(
  { ...fixture, assume: [], aliases: [] },
  "inconclusive",
);
assert.equal(unproved.diagnostics[0].code, "unproved-bounds");
assert(Number(unproved.invalidAccess.index) >= unproved.invalidAccess.length);
assert.equal(unproved.counterexample, null);

const inconsistent = await proof(
  {
    ...fixture,
    assume: [...fixture.assume, ["eq", "i", "j"]],
  },
  "inconclusive",
);
assert.equal(inconsistent.diagnostics[0].code, "inconsistent-assumptions");
assert.equal(inconsistent.checksPerformed, 1);

await proof(
  {
    width: 8,
    inputs: ["i", "v"],
    arrays: { data: 1 },
    left: {
      value: [
        "ite",
        ["in-bounds", "data", "i"],
        ["load", ["store", "data", "i", "v"], "i"],
        "0x0",
      ],
    },
    right: { value: ["ite", ["eq", "i", "0x0"], "v", "0x0"] },
  },
  "proven-equivalent",
);

const wide = await proof(
  {
    width: 64,
    inputs: [],
    arrays: { data: 2 },
    left: {
      value: ["ashr", "0xffffffffffffffff", "0xffffffffffffffff"],
      memory: { out: ["fill", "data", "0xffffffffffffffff"] },
    },
    right: {
      value: "0xfffffffffffffffe",
      memory: { out: ["fill", "data", "0xffffffffffffffff"] },
    },
  },
  "proven-different",
);
assert.equal(wide.counterexample.differences[0].left, "0xffffffffffffffff");
assert.equal(wide.counterexample.differences[0].right, "0xfffffffffffffffe");

await proof(
  {
    width: 16,
    inputs: ["enabled", "v"],
    arrays: { data: 3 },
    left: {
      value: [
        "load",
        ["ite", ["eq", "enabled", "0x1"], ["fill", "data", "v"], "data"],
        "0x1",
      ],
      memory: {
        out: [
          "ite",
          ["eq", "enabled", "0x1"],
          ["store", "data", "0x1", "v"],
          "data",
        ],
      },
    },
    right: {
      value: ["ite", ["eq", "enabled", "0x1"], "v", ["load", "data", "0x1"]],
      memory: {
        out: [
          "store",
          "data",
          "0x1",
          ["ite", ["eq", "enabled", "0x1"], "v", ["load", "data", "0x1"]],
        ],
      },
    },
  },
  "proven-equivalent",
);

const strictBooleanBounds = await proof(
  {
    width: 8,
    inputs: ["i"],
    arrays: { data: 1 },
    left: {
      value: [
        "ite",
        [
          "both",
          ["in-bounds", "data", "i"],
          ["eq", ["load", "data", "i"], "0x1"],
        ],
        "0x1",
        "0x0",
      ],
    },
    right: { value: "0x0" },
  },
  "inconclusive",
);
assert.equal(strictBooleanBounds.diagnostics[0].code, "unproved-bounds");

const malformed = [
  { ...fixture, left: { value: ["execute", "i"] } },
  { ...fixture, left: { value: "0x100" } },
  { ...fixture, left: { value: "i" } },
  { ...fixture, arrays: { data: 33 } },
  { ...fixture, assume: [["eq", ["load", "data", "i"], "x"]] },
  {
    ...fixture,
    arrays: { data: 4, other: 2 },
    left: { memory: { data: ["ite", ["eq", "i", "j"], "data", "other"] } },
  },
  {
    ...fixture,
    left: {
      memory: {
        data: Array.from({ length: 24 }).reduce(
          (term) => ["store", term, "i", "x"],
          "data",
        ),
      },
    },
  },
];
for (const spec of malformed) await assert.rejects(compareMemory(spec));

console.log(
  "PASS finite-array SMT equivalence, alias cases, direct witness replay, guarded bounds, exact 64-bit outputs and malformed-input limits",
);
