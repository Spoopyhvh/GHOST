import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  compileScalar,
  exploreScalar,
  ScalarMachine,
} from "../Sources/GhostExec/scalar.mjs";
import { reportExtension } from "../sdk/report.mjs";

const report = JSON.parse(
  execFileSync("dist/GhostCLI", ["fixtures/joins-arm64.o"]),
);
const find = (name) =>
  compileScalar(report, report.functions.find((f) => f.name === name).address);
const choose = find("_choose");
for (const x of [0, 1, 0xffffffff]) {
  for (const y of [0, 5, 0xffffffff]) {
    const machine = new ScalarMachine(choose, {
      w0: "0x" + x.toString(16),
      w1: "0x" + y.toString(16),
    });
    const trace = machine.run(8);
    assert.equal(trace.status, "returned");
    assert.equal(BigInt(trace.result), BigInt((y + (x === 0 ? 7 : 19)) >>> 0));
    assert.equal(trace.branches[0].taken, x === 0);
  }
}
const paused = new ScalarMachine(choose, { w0: "0x0", w1: "0xffffffff" });
assert.equal(paused.run(8, "0xc").status, "breakpoint");
assert.equal(paused.snapshot().trace.length, 1);
assert.equal(BigInt(paused.run(8).result), 6n);

const checkpointed = new ScalarMachine(choose, { w0: "0x0", w1: "0x5" });
const zero = checkpointed.createCheckpoint();
assert.equal(checkpointed.run(8).result, "0xc");
checkpointed.restoreCheckpoint(zero);
assert.equal(checkpointed.pc, "0x0");
assert.equal(checkpointed.run(8).steps, 8);
assert.equal(checkpointed.snapshot().restorations, 1);
const temp = mkdtempSync(join(tmpdir(), "ghost-scalar-"));
try {
  for (const architecture of ["arm64", "x86_64"]) {
    const path = join(temp, architecture + ".o");
    execFileSync("clang", [
      "-arch",
      architecture,
      "-c",
      "fixtures/native_widths.S",
      "-o",
      path,
    ]);
    const report = JSON.parse(execFileSync("dist/GhostCLI", [path]));
    const native = (name) =>
      compileScalar(
        report,
        report.functions.find((f) => f.name === name).address,
      );
    const wide = native("_wide_mixed");
    const inputs = Object.fromEntries(
      wide.inputs.map((key, index) => [
        key,
        index === 0 ? "0xfedcba9876543210" : "0xddddbbbbffffaaaa",
      ]),
    );
    assert.equal(
      BigInt(new ScalarMachine(wide, inputs).run(16).result),
      BigInt.asUintN(64, 0x7654321000000000n + 0xddddbbbbffffaaaan),
    );
    assert.equal(
      new ScalarMachine(native("_wide_constant"), {}).run(16).result,
      "0xfedc89ab00000def",
    );
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}

const classify = find("_classify");
const result = exploreScalar(
  classify,
  { w0: ["0x0", "0x80000000", "0x2"], w1: ["0x1", "0x0"] },
  32,
);
assert.equal(result.status, "complete-on-domain");
assert.equal(result.complete, 6);
assert.equal(result.paths.length, 3);
assert.equal(
  result.paths.reduce((sum, path) => sum + path.count, 0),
  6,
);
for (const path of result.paths) {
  const a = BigInt.asIntN(32, BigInt(path.example.w0)),
    b = BigInt.asIntN(32, BigInt(path.example.w1));
  assert.equal(BigInt(path.result), a < b ? (a < 0 ? 9n : 5n) : 3n);
  assert(
    path.constraints.every(
      (c) => typeof c.taken === "boolean" && path.expressions[c.condition],
    ),
  );
}
const limited = exploreScalar(
  find("_countsum"),
  { w0: ["0x4000000", "0x0"] },
  8,
);
assert.equal(limited.status, "budget");
assert.equal(limited.exhausted, 1);
assert.equal(limited.complete, 1);
assert.throws(
  () => new ScalarMachine(choose, { w0: "0x100000000", w1: "0x0" }),
);
assert.throws(() => compileScalar(report, "0xdead"));
const spec = {
  apiVersion: 1,
  kind: "report",
  id: "local.test",
  report: { select: "functions", fields: ["name"], limit: 1 },
};
assert.equal(reportExtension(report, spec).rows[0].name, "_choose");
assert.throws(() => reportExtension(report, { ...spec, apiVersion: 2 }));
assert.throws(() =>
  reportExtension(report, {
    ...spec,
    report: { ...spec.report, select: "__proto__" },
  }),
);
console.log(
  "Passed scalar state transitions, wrapping, 64-bit traces, checkpoints, breakpoints, 6 finite-domain cases, bounded loops and extension schema",
);
