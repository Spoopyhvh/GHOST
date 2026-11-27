import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { flowGraph, traceFlow } from "../Sources/GhostIntelligence/flow.mjs";
import {
  analyzeBehavior,
  memoryDependencies,
} from "../Sources/GhostIntelligence/behavior.mjs";
import {
  intelligenceSchema,
  registerIntelligenceTools,
} from "../server/intelligence.mjs";

const cli = process.env.GHOST_TEST_CLI ?? "dist/GhostCLI";
const inspect = (file) => JSON.parse(execFileSync(cli, [file]));
const arm64 = inspect("fixtures/joins-arm64.o");
const intel = inspect("fixtures/joins-x64.o");
const choose = (snapshot) =>
  snapshot.functions.find((fn) => fn.name === "_choose");
const armChoose = choose(arm64);
const armOutput = analyzeBehavior(arm64, armChoose, "outputs");
assert.deepEqual(armOutput.metrics, {
  instructions: 6,
  reachableIROperations: 6,
  opaqueOperations: 0,
  blocks: 4,
  edges: 4,
  loops: 0,
  directBranchComplexity: 2,
});
const [returned] = armOutput.items;
assert.deepEqual(returned.carriers, ["w0"]);
const returnSources = Object.fromEntries(
  returned.inputs.map((row) => [row.register, row.influence]),
);
assert.deepEqual(returnSources, { w0: "possible-control", w1: "observed-ssa" });
assert.deepEqual(
  analyzeBehavior(intel, choose(intel), "outputs").items[0].inputs.map(
    (input) => [input.register, input.influence],
  ),
  [["edi", "possible-control"]],
);
assert.equal(armOutput.effects.machinePurity, "undetermined");

const graph = flowGraph(armChoose);
const phi = armChoose.semantic.ssa.find(
  (row) => row.op === "phi" && row.register === "w2",
);
assert.deepEqual(
  graph.edges
    .filter((edge) => edge.to === "value:" + phi.id && edge.kind === "data")
    .map((edge) => edge.predecessor),
  ["0x4", "0xc"],
);
assert.equal(
  graph.edges.filter(
    (edge) => edge.to === "value:" + phi.id && edge.kind === "control",
  ).length,
  2,
);
const direct = traceFlow(
  graph,
  { kind: "definition", id: "in_w0" },
  "forward",
  "data",
);
assert(
  direct.items.some(
    (row) => row.address === "0x0" && row.nodeType === "instruction",
  ),
);
assert(!direct.items.some((row) => row.operation === "return"));
const potential = traceFlow(
  graph,
  { kind: "definition", id: "in_w0" },
  "forward",
  "all",
);
assert(
  potential.items.some(
    (row) => row.operation === "return" && row.influence === "possible-control",
  ),
);
const backward = traceFlow(
  graph,
  { kind: "instruction", address: "0x0014" },
  "backward",
  "data",
);
assert(backward.items.some((row) => row.id === "value:in_w1"));
assert(!backward.items.some((row) => row.id === "value:in_w0"));
assert.throws(
  () => traceFlow(graph, { kind: "instruction", address: "0xdead" }, "forward"),
  /outside/,
);

const count = arm64.functions.find((fn) => fn.name === "_countsum");
const loop = analyzeBehavior(arm64, count, "outputs");
assert.equal(loop.metrics.loops, 1);
const loopGraph = flowGraph(count);
const induction = traceFlow(
  loopGraph,
  { kind: "definition", id: "in_w0" },
  "forward",
  "all",
);
assert.equal(induction.truncated, false);
assert.equal(
  new Set(induction.items.map((row) => row.id)).size,
  induction.items.length,
);
assert(induction.items.some((row) => row.operation === "return"));

const site = mkdtempSync(join(tmpdir(), "ghost-intelligence-"));
try {
  const compiled = join(site, "compiler");
  execFileSync("clang++", ["-O1", "fixtures/compiler.cpp", "-o", compiled]);
  const project = inspect(compiled);
  const spills = project.functions.find((fn) => fn.name === "_spills");
  const memory = memoryDependencies(project, spills).items;
  const write = memory.find((row) => row.kind === "stack-write");
  const load = memory.find((row) => row.kind === "stack-read");
  assert.equal(write.slot, load.slot);
  assert.equal(load.width, 32);
  assert.deepEqual(
    load.reachingDefinitions.map((row) => row.address),
    [write.address],
  );
  const arbitraryMemory = project.functions.find((fn) => fn.name === "_fields");
  assert(
    memoryDependencies(project, arbitraryMemory).items.some(
      (row) => row.kind === "unresolved-effect",
    ),
  );
  assert.equal(
    analyzeBehavior(project, arbitraryMemory).effects.status,
    "external-effects-unresolved",
  );
} finally {
  rmSync(site, { recursive: true, force: true });
}

const app = inspect("fixtures/branches-arm64");
const main = app.functions.find((fn) => fn.name === "_main");
const effects = analyzeBehavior(app, main, "effects");
assert(
  effects.items.some(
    (row) => row.kind === "call" && row.targetFunction === "_tally",
  ),
);
assert(
  effects.items.some(
    (row) => row.kind === "address-reference" && row.referenceKind === "page",
  ),
);
assert.equal(effects.effects.status, "external-effects-unresolved");
const legacy = { ...main, semantic: undefined };
assert.equal(flowGraph(legacy).status, "unavailable");
assert.equal(analyzeBehavior(app, legacy).status, "legacy");

const registered = new Map();
registerIntelligenceTools(
  (name, description, shape, handle) => {
    registered.set(name, { description, shape: z.strictObject(shape), handle });
  },
  {
    project: z.string(),
    address: z.string(),
    findFunction: (r, address) =>
      r.functions.find((fn) => fn.address === address),
  },
);
assert.equal(registered.size, 5);
for (const [name, { shape, handle }] of registered) {
  const req = {
    project: "p",
    address: armChoose.address,
    limit: 1,
    ...(name.startsWith("trace_")
      ? { anchor: { kind: "definition", id: "in_w1" } }
      : {}),
  };
  const value = intelligenceSchema(name).parse(handle(shape.parse(req), arm64));
  assert(value.items.length <= 1);
  if (value.total > 0) {
    const later = intelligenceSchema(name).parse(
      handle(shape.parse({ ...req, offset: 1 }), arm64),
    );
    assert.equal(later.total, value.total);
    assert.notDeepEqual(later.items, value.items);
  }
  assert.equal(shape.safeParse({ ...req, limit: 129 }).success, false);
}
console.log(
  "Passed ARM64 and x86-64 behavior evidence, phi routes, forward/backward slices, loop bounds, stack provenance, unresolved effects, pagination and five tool schemas",
);
