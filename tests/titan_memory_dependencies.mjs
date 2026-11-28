import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stackAliases } from "../Sources/GhostIntelligence/stack-ranges.mjs";
import { memoryDependencies } from "../Sources/GhostIntelligence/behavior.mjs";

const cli = process.env.GHOST_TEST_CLI ?? resolve("dist/GhostCLI");
const temporary = mkdtempSync(join(tmpdir(), "ghost-titan-memory-"));
try {
  for (const arch of ["arm64", "x86_64"]) {
    const object = join(temporary, arch + ".o");
    execFileSync("clang", ["-arch", arch, "-c", "fixtures/holdout/native_flags_and_bytes.S", "-o", object]);
    const report = JSON.parse(execFileSync(cli, [object], { maxBuffer: 32 * 1024 * 1024 }));
    const fn = report.functions.find((f) => f.name === "_held_stack_phi");
    assert.equal(fn.semantic.status, "modeled");
    const loadFor = (candidate) =>
      memoryDependencies(report, candidate).items.find((item) => item.kind === "stack-read");
    const original = loadFor(fn);
    const writes = fn.semantic.ir.filter((i) => i.memoryAccess?.access === "write");
    assert.deepEqual(writes.map((i) => i.memoryAccess.bytes), [8, 4]);
    const aliases = stackAliases(fn, original.address);
    assert.equal(aliases.status, "available");
    for (const write of writes) {
      const match = aliases.rows.find(([address]) => address === write.address);
      assert.equal(match[4], write.memoryAccess.bytes === 8 ? "identical-range" : "overlapping");
      assert.equal(match[5], write.memoryAccess.bytes);
    }
    assert.equal(original.width, 64);
    assert.equal(original.reachingStores.length, 8);
    for (const [i, lane] of original.reachingStores.entries()) {
      const expected = i < 4 ? [writes[0].address] : writes.map((w) => w.address);
      assert.deepEqual([...lane.addresses].sort(), expected.sort());
      assert.equal(lane.status, i < 4 ? "definite" : "possible");
    }

    // A load at a join shares its address with unrelated phi definitions.
    // Only the operands actually consumed by the load supply its direct roots.
    const result = fn.semantic.ssa.find((r) =>
      r.address === original.address && r.op === "assemble.bytes");
    assert(result);
    assert.deepEqual(original.reachingDefinitions.map((r) => r.id).sort(), [...result.operands].sort());
    const slot = original.reachingStores[4].slot;
    const phiFor = (candidate) =>
      candidate.semantic.ssa.find((r) => r.op === "phi" && r.register === slot);
    const laneFor = (candidate) => loadFor(candidate).reachingStores.find((r) => r.slot === slot);

    // Distinct incoming edges can carry the same memory version.
    const converging = structuredClone(fn);
    const convergingPhi = phiFor(converging);
    convergingPhi.operands[0] = convergingPhi.operands[1];
    assert.equal(laneFor(converging).status, "definite");
    assert.equal(laneFor(converging).addresses.length, 1);

    // A reachable, origin-free cycle coexists with one valid store. The
    // valid arm alone cannot establish the last writer on every path.
    const cyclic = structuredClone(fn);
    const joinPhi = phiFor(cyclic);
    const cycle = { ...joinPhi, id: "cycle", operands: ["cycle"], predecessors: [joinPhi.address] };
    cyclic.semantic.ssa.push(cycle);
    joinPhi.operands[0] = cycle.id;
    assert.equal(laneFor(cyclic).status, "unresolved");

    const duplicated = structuredClone(fn);
    duplicated.semantic.ssa.push(structuredClone(phiFor(duplicated)));
    assert.equal(laneFor(duplicated).status, "unresolved");

    const missing = structuredClone(fn);
    phiFor(missing).operands[0] = "missing-definition";
    assert.equal(laneFor(missing).status, "unresolved");

    const brokenEdges = structuredClone(fn);
    phiFor(brokenEdges).predecessors.pop();
    assert.equal(laneFor(brokenEdges).status, "unresolved");

    const wrongEffect = structuredClone(fn);
    const source = wrongEffect.semantic.ssa.find((r) => r.id === phiFor(wrongEffect).operands[0]);
    source.op = "store64";
    assert.equal(laneFor(wrongEffect).status, "unresolved");

    const partial = report.functions.find((f) => f.name === "_held_uninitialized");
    assert.equal(partial.semantic.status, "partial");
    assert.equal(loadFor(partial)?.reachingStores, undefined);
    console.log(arch + " passed overlapping bytes, join roots, shared predecessors, cycles, malformed SSA and partial coverage");
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
