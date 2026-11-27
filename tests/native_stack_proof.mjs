import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compareNativeProjections } from "../Sources/GhostProof/native.mjs";
import { memoryDependencies } from "../Sources/GhostIntelligence/behavior.mjs";

const cli = process.env.GHOST_TEST_CLI ?? resolve("dist/GhostCLI");
const compiler = "/usr/bin/clang";
const input = resolve("fixtures/native_stack.c");
const run = (path, args) =>
  execFileSync(path, args, { encoding: "utf8", timeout: 30000 });
const folder = mkdtempSync(join(tmpdir(), "ghost-native-stack-"));
const source = join(folder, "verify.c");
const executable = join(folder, "verify");
const nativeType = ["uint64_t", "uint32_t"];
const constants = [
  "0x0", "0x1", "0x7fffffff", "0x80000000", "0xffffffff",
  "0x100000000", "0x8000000000000000", "0xffffffffffffffff",
];
const changed = "stack_changed";
const equivalent = "stack_wide";
const lift = (isa, name, fn) =>
  [
    "static uint64_t lift_" + isa + "_" + name + "(" +
      fn.semantic.inputs.map((reg) => "uint64_t in_" + reg).join(",") + ") {",
    ...fn.semantic.lines.map((line) => line.text),
    "}",
  ];

try {
  const builds = {};
  const generated = [
    "#include <stdint.h>",
    "#include <stdio.h>",
    "#include <stdlib.h>",
    ...[equivalent, changed].map((name) =>
      "extern uint64_t " + name + "(" + nativeType.join(",") + ");"),
  ];
  for (const [isa, frame, carriers] of [
    ["arm64", "-fomit-frame-pointer", ["x0", "x1"]],
    ["x86_64", "-fno-omit-frame-pointer", ["rdi", "rsi"]],
  ]) {
    const object = join(folder, isa + ".o");
    run(compiler, ["-arch", isa, "-O2", frame, "-fno-stack-protector", "-c", input, "-o", object]);
    const report = JSON.parse(run(cli, [object]));
    const get = (name) => report.functions.find((row) => row.name === "_" + name);
    for (const name of [equivalent, changed]) {
      const fn = get(name);
      assert.equal(fn.semantic.status, "modeled", JSON.stringify(fn.semantic.diagnostics));
      assert.deepEqual(fn.semantic.inputs, carriers);
      assert(fn.semantic.ssa.some((d) => d.op === "store64" && d.width === 64));
      assert(fn.semantic.ssa.some((d) => d.op === "store32" && d.width === 32));
      const observed = memoryDependencies(report, fn).items;
      const load = observed.find((row) => row.kind === "stack-read" && row.width === 64);
      assert.equal(load.reachingDefinitions[0].operation, "store64");
      assert(fn.semantic.lines.some((row) => row.address === load.address));
      generated.push(...lift(isa, name, fn));
    }
    const alias = get("stack_alias");
    assert.equal(alias.semantic.status, "modeled");
    assert.equal(alias.semantic.memoryModel, "local-byte-ssa");
    assert(alias.semantic.ssa.some((row) => row.op === "extract.byte" && row.width === 8));
    generated.push(...lift(isa, "stack_alias", alias));
    builds[isa] = { get, carriers };
  }

  const left = builds.arm64, right = builds.x86_64;
  const proof = await compareNativeProjections(left.get(equivalent), right.get(equivalent), left.carriers, right.carriers);
  assert.equal(proof.status, "proven-equivalent");
  assert(proof.memoryAssumptions.length > 0);
  assert(proof.left.stackAccesses.some((row) => row.operation === "load64"));
  assert(proof.right.stackAccesses.some((row) => row.operation === "store32"));
  const inequivalence = await compareNativeProjections(left.get(equivalent), right.get(changed), left.carriers, right.carriers);
  assert.equal(inequivalence.status, "proven-different");
  assert.equal((await compareNativeProjections(left.get("stack_alias"), right.get(equivalent), left.carriers, right.carriers)).status, "unsupported");

  generated.push(
    "int main(int argc, char **argv) {",
    "  if (argc == 3) {",
    "    uint64_t a = strtoull(argv[1], 0, 16);",
    "    uint32_t b = (uint32_t)strtoull(argv[2], 0, 16);",
    '    printf("0x%llx 0x%llx\\n", (unsigned long long)stack_wide(a,b), (unsigned long long)stack_changed(a,b));',
    "    return 0;",
    "  }",
    "  const uint64_t samples[] = {" + constants.map((value) => value + "ULL").join(",") + "};",
    "  for (unsigned i = 0; i < sizeof samples / sizeof samples[0]; i++) {",
    "    if (lift_arm64_stack_alias(samples[i]) != (uint32_t)samples[i] || lift_x86_64_stack_alias(samples[i]) != (uint32_t)samples[i]) return 4;",
    "    for (unsigned j = 0; j < sizeof samples / sizeof samples[0]; j++) {",
    "      uint64_t a = samples[i]; uint32_t b = (uint32_t)samples[j];",
    "      uint64_t expected = a + b;",
    "      if (stack_wide(a,b) != expected || stack_changed(a,b) != expected + 1) return 1;",
    "      if (lift_arm64_stack_wide(a,samples[j]) != expected || lift_x86_64_stack_wide(a,samples[j]) != expected) return 2;",
    "      if (lift_arm64_stack_changed(a,samples[j]) != expected + 1 || lift_x86_64_stack_changed(a,samples[j]) != expected + 1) return 3;",
    "    }",
    "  }",
    "  return 0;",
    "}",
  );
  writeFileSync(source, generated.join("\n"));
  run(compiler, ["-O2", "-fsanitize=undefined", source, input, "-o", executable]);
  run(executable, []);
  const witness = inequivalence.counterexample;
  const oracle = run(executable, [witness.inputs.arg0, witness.inputs.arg1]).trim().split(" ");
  assert.deepEqual(oracle, [witness.left, witness.right]);
  console.log("PASS native stack widths, byte-level overlap reconstruction, 256 compiled reconstruction comparisons, cross-ISA proof, and independent native counterexample replay");
} finally {
  rmSync(folder, { recursive: true, force: true });
}
