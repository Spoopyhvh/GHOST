import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../", import.meta.url));
const catalog = [
  ["native-scalar", "tests/native_widths.py", "python3", ["fixtures/native_widths.S"]],
  ["native-control", "tests/semantics.py", "python3", ["fixtures/joins.S"]],
  ["raw-architectures", "tests/architectures.py", "python3", ["tests/architectures.py"]],
  ["elf-image-plans", "tests/vm-image.mjs", process.execPath, ["fixtures/branches-arm64"]],
  ["symbolic-memory", "tests/memory-proof.mjs", process.execPath, ["fixtures/proof/memory-disjoint.json"]],
  ["native-holdout", "tests/heldout_quality.py", "python3", ["fixtures/holdout/metrics.c"]],
  ["native-stack-projection", "tests/native_stack_proof.mjs", process.execPath, ["fixtures/native_stack.c"]],
  ["lua-reconstruction", "tests/lua-reconstruction.mjs", process.execPath, ["fixtures/lua-bytecode/capture-cells.lua", "fixtures/lua-bytecode/open-tuples.lua"]],
  ["lua-bytecode", "tests/lua-bytecode.mjs", process.execPath, ["fixtures/lua-bytecode"]],
  ["python-bytecode", "tests/python.mjs", process.execPath, ["fixtures/python"]],
  ["jvm-bytecode", "tests/jvm.mjs", process.execPath, ["fixtures/jvm"]],
  ["webassembly", "tests/wasm.mjs", process.execPath, ["fixtures/wasm_lab.c"]],
];
const selected = process.argv[2];
const suites = selected ? catalog.filter(([name]) => name === selected) : catalog;
if (!suites.length) {
  console.error("Unknown lab suite");
  process.exit(2);
}
const results = [];
for (const [id, test, executable, fixtures] of suites) {
  const start = performance.now();
  const child = spawnSync(executable, [test], { cwd, encoding: "utf8", timeout: 90000, maxBuffer: 256 * 1024 });
  const transcript = (child.stdout ?? "") + (child.stderr ?? "");
  results.push({
    id, fixtures, test, expectedExit: 0, actualExit: child.status, signal: child.signal,
    status: child.status === 0 ? "passed" : "failed", elapsedMs: Math.round(performance.now() - start),
    transcriptSha256: createHash("sha256").update(transcript).digest("hex"),
    diagnostic: child.status === 0 ? null : (child.error?.message ?? transcript).slice(-2048),
  });
}
console.log(JSON.stringify({ schema: "ghost-lab/v1", host: { arch: process.arch, platform: process.platform }, results }, null, 2));
if (results.some((row) => row.status !== "passed")) process.exitCode = 1;
