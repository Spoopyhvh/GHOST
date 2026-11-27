import { readFileSync, readdirSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { analyzeBytecode } from "../Sources/GhostLua/bytecode.mjs";

const fixtureRoot = new URL("../fixtures/lua-bytecode/", import.meta.url);
const chunks = readdirSync(fixtureRoot)
  .filter((name) => name.endsWith(".luac"))
  .map((name) => readFileSync(new URL(name, fixtureRoot)));
const totalBytes = chunks.reduce((sum, bytes) => sum + bytes.length, 0);
function pass() {
  let instructions = 0;
  for (const bytes of chunks) {
    const report = analyzeBytecode(bytes);
    for (const fn of report.functions) instructions += fn.instructions.length;
  }
  return instructions;
}
for (let i = 0; i < 25; i++) pass();
const timings = [];
let instructions = 0;
for (let i = 0; i < 100; i++) {
  const start = performance.now();
  instructions = pass();
  timings.push(performance.now() - start);
}
timings.sort((a, b) => a - b);
console.log(
  JSON.stringify(
    {
      workload: "Full static analysis in one Node process",
      node: process.version,
      arch: process.arch,
      chunksPerSample: chunks.length,
      bytesPerSample: totalBytes,
      instructionsPerSample: instructions,
      samples: timings.length,
      medianMs: Number(((timings[49] + timings[50]) / 2).toFixed(3)),
      p95Ms: Number(timings[94].toFixed(3)),
    },
    null,
    2,
  ),
);
