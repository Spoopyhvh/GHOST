import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { compareMemory } from "../Sources/GhostProof/memory.mjs";

const spec = JSON.parse(
  readFileSync(
    new URL("../fixtures/proof/memory-disjoint.json", import.meta.url),
  ),
);
const samples = 20;
async function measure() {
  const start = performance.now();
  assert.equal((await compareMemory(spec)).status, "proven-equivalent");
  return performance.now() - start;
}
const cold = await measure();
const warm = [];
for (let i = 0; i < samples; i++) warm.push(await measure());
warm.sort((a, b) => a - b);
const ms = (value) => +value.toFixed(2);
console.log(
  JSON.stringify(
    {
      fixture: "memory-disjoint",
      coldMs: ms(cold),
      runs: warm.length,
      warmMinMs: ms(warm[0]),
      warmMaxMs: ms(warm.at(-1)),
      warmMedianMs: ms((warm[samples / 2 - 1] + warm[samples / 2]) / 2),
    },
    null,
    2,
  ),
);
