// Exercise the real block bitset, instruction decoder and saved-graph reader.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateSSA } from "../Sources/GhostIntelligence/validate-ssa.mjs";

const folder = mkdtempSync(join(tmpdir(), "ghost-limits-"));
try {
  const source = join(folder, "limits.s"), image = join(folder, "limits.o");
  const functions = [];
  for (const [blocks, instructions] of [[256, 1024], [257, 1024], [256, 1025]]) {
    // B-1 conditional blocks and one common exit containing the remaining instructions.
    const name = "_f" + blocks + "_" + instructions;
    functions.push(".globl " + name, name + ":", ...Array(blocks - 1).fill("cbz x0, 1f"),
      "1:", ...Array(instructions - blocks).fill("add x0, x0, #1"), "ret");
  }
  writeFileSync(source, ".text\n.p2align 2\n" + functions.join("\n") + "\n");
  execFileSync("clang", ["-arch", "arm64", "-c", source, "-o", image]);
  const report = JSON.parse(execFileSync(process.env.GHOST_TEST_CLI || "dist/GhostCLI",
    [image, "auto", "0", "65536", "--best-effort"], { maxBuffer: 64 << 20, timeout: 20000 }));
  const find = name => report.functions.find(f => f.name === name);
  const edge = find("_f256_1024");
  assert.equal(edge.cfg.nodes.length, 256);
  assert.equal(edge.semantic.ir.length, 1024);
  assert.equal(edge.semantic.status, "modeled");
  assert.equal(validateSSA(edge).status, "validated");
  for (const list of [edge.cfg.nodes, edge.semantic.ir]) {
    list.push(list.at(-1));
    assert.match(validateSSA(edge).reason, /validation budget exceeded/);
    list.pop();
  }
  for (const name of ["_f257_1024", "_f256_1025"]) {
    const s = find(name).semantic;
    assert.equal(s.status, "budget");
    assert.equal(s.bestEffort.status, "unavailable");
    assert.match(s.bestEffort.reason, /256 blocks or 1024 instructions/);
  }
  console.log("PASS 256-block, 1024-instruction boundary and both one-over refusals");
} finally {
  rmSync(folder, { recursive: true, force: true });
}
