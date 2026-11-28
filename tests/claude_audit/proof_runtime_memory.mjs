// GHOST 9.1 audit regressions CA-02 and CA-08 (in-process). Thousands of
// proofs in one thread must keep resident memory flat (each context is
// deleted when its proof settles) and concurrent callers must be serialized
// without corrupting the Z3 heap.
import assert from "node:assert/strict";
import { compareExpressions, exploreDecisionTree } from "../../Sources/GhostProof/proof.mjs";
const rss = () => Math.round(process.memoryUsage().rss / 2 ** 20);
const start = rss();
const rounds = Number(process.argv[2] ?? 3000);
let warm;
for (let i = 0; i < rounds; i++) {
  const k = "0x" + ((i % 250) + 1).toString(16);
  const r = await compareExpressions({ width: 64, inputs: ["a", "b"], left: ["mul", ["add", "a", k], "b"], right: ["add", ["mul", "a", "b"], ["mul", k, "b"]] });
  if (r.status !== "proven-equivalent") throw Error(JSON.stringify(r));
  if (i % 50 === 0) await exploreDecisionTree({ width: 32, inputs: ["a"], program: ["branch", ["ult", "a", k], ["return", "a"], ["return", k]] });
  if (i === 300) warm = rss();
}
// Concurrent callers are serialized safely.
const all = await Promise.all(Array.from({ length: 50 }, (_, i) => compareExpressions({ width: 32, inputs: ["a"], left: ["xor", "a", "0x" + (i + 1).toString(16)], right: "a" })));
if (!all.every((r) => r.status === "proven-different")) throw Error("concurrent");
const end = rss();
console.log(JSON.stringify({ test: "CA-02/CA-08 in-process proof runtime", proofs: rounds + 50, rssStartMiB: start, rssAfterWarmupMiB: warm, rssEndMiB: end }));
assert(end - warm < 128, `resident memory grew ${end - warm} MiB after warm-up`);
console.log("PASS proof contexts are freed deterministically and concurrent callers are serialized");
