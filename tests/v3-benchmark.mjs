import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { analyzeLua } from "../Sources/GhostLua/analyze.mjs";
import { compileScalar, exploreScalar, ScalarMachine } from "../Sources/GhostExec/scalar.mjs";

function measure(fn) {
  fn();
  const timings = [];
  for (let i = 0; i < 25; i++) {
    const start = performance.now();
    fn();
    timings.push(performance.now() - start);
  }
  timings.sort((x, y) => x - y);
  return { median_ms: Number(timings[12].toFixed(3)), p90_ms: Number(timings[22].toFixed(3)), samples: 25 };
}
const source = Buffer.from(Array.from({ length: 300 }, (_, i) => "local _" + i + " = 2+3*4").join("\n"));
const chunk = readFileSync("fixtures/lua-bytecode/lua-5.4.8.luac");
const report = JSON.parse(execFileSync("dist/GhostCLI", ["fixtures/joins-arm64.o"]));
const model = compileScalar(report, "0x0");
const args = { w0: "0x1", w1: "0xff" };
const domain = { w0: ["0x0", "0x1", "0x2", "0x3"], w1: Array.from({ length: 16 }, (_, i) => "0x" + i.toString(16)) };
console.log(JSON.stringify({
  node: process.version,
  source: { bytes: source.byteLength, sha256: createHash("sha256").update(source).digest("hex"), ...measure(() => analyzeLua(source)) },
  chunk: { bytes: chunk.byteLength, ...measure(() => analyzeLua(chunk)) },
  scalarTrace100: measure(() => { for (let n = 0; n < 100; n++) new ScalarMachine(model, args).run(16); }),
  scalarFiniteDomain64: measure(() => exploreScalar(model, domain, 16)),
}, null, 2));
