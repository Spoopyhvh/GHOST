import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { validateSSA } from "../Sources/GhostIntelligence/validate-ssa.mjs";

for (const arch of ["arm64", "x64"]) {
  const report = JSON.parse(execFileSync("dist/GhostCLI", ["fixtures/branches-" + arch]));
  const object = JSON.parse(execFileSync("dist/GhostCLI", ["fixtures/joins-" + (arch === "x64" ? "x64" : "arm64") + ".o"]));
  for (const f of [...report.functions, ...object.functions]) {
    if (f.semantic.status !== "modeled") continue;
    const valid = validateSSA(f);
    assert.equal(valid.status, "validated", JSON.stringify([f.name, valid]));
  }
  const joined = object.functions.find((f) => f.semantic.ssa?.some((d) => d.op === "phi" &&
    d.operands.length === 2 && d.operands[0] !== d.operands[1]));
  assert(joined);
  const damaged = structuredClone(joined);
  const phi = damaged.semantic.ssa.find((d) => d.op === "phi" &&
    d.operands.length === 2 && d.operands[0] !== d.operands[1]);
  const producer = phi.operands[0];
  phi.operands[0] = "#0";
  assert.match(validateSSA(damaged).reason, /missing SSA input/);
  phi.operands[0] = producer;
  phi.predecessors.reverse();
  assert.equal(validateSSA(damaged).status, "invalid");
  phi.predecessors[0] = phi.predecessors[1];
  assert.match(validateSSA(damaged).reason, /predecessor/);
}
console.log("Passed cross-ISA SSA dominance, phi edge coverage and swapped predecessor regression");
