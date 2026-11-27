// Compile and execute only the two checked-in/inline sources owned by this suite.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { compileScalar, ScalarMachine } from "../Sources/GhostExec/scalar.mjs";

const dir = mkdtempSync(join(tmpdir(), "ghost-scalar-effects-"));
const cli = resolve(process.env.GHOST_TEST_CLI || "dist/GhostCLI");
const command = (file, args) =>
  execFileSync(file, args, {
    encoding: "utf8",
    timeout: 20000,
    maxBuffer: 32 * 1024 * 1024,
  });
const values = [
  0n,
  1n,
  127n,
  128n,
  255n,
  0xffffffffn,
  0x100000000n,
  1n << 44n,
  (1n << 63n) - 1n,
  1n << 63n,
  0xffffffffffffffffn,
];
const names = [
  "carry",
  "signed",
  "mixed_flags",
  "register_byte",
  "stack_phi",
  "splice",
  "splice_changed",
  "logical_unsigned",
  "logical_signed",
];
const asm = `
.text
.p2align 2
.globl _held_logical_unsigned
_held_logical_unsigned:
#if defined(__aarch64__)
 tst x0,x1
 csel x0,x0,x1,lo
#else
 movq %rsi,%rax
 testq %rdi,%rsi
 cmovbq %rdi,%rax
#endif
 ret
.globl _held_logical_signed
_held_logical_signed:
#if defined(__aarch64__)
 tst x0,x1
 csel w0,w0,w1,lt
#else
 movl %esi,%eax
 testq %rdi,%rsi
 cmovll %edi,%eax
#endif
 ret
`;

const hex = (i) => "0x" + i.toString(16);
const measurements = [];
try {
  writeFileSync(join(dir, "logical.S"), asm);
  for (const arch of ["arm64", "x86_64"]) {
    const obj = join(dir, arch + ".o"),
      extra = join(dir, arch + "-logic.o");
    for (const [file, out] of [
      ["fixtures/holdout/native_flags_and_bytes.S", obj],
      [join(dir, "logical.S"), extra],
    ])
      command("/usr/bin/clang", ["-arch", arch, "-c", file, "-o", out]);
    const reports = [obj, extra].map((file) =>
      JSON.parse(command(cli, [file])),
    );
    const rows = names.map((name) => {
      const source = reports.find((report) =>
        report.functions.some((f) => f.name === "_held_" + name),
      );
      const fn = source.functions.find((f) => f.name === "_held_" + name);
      return {
        name,
        address: fn.address,
        source,
        program: compileScalar(source, fn.address),
      };
    });
    const nativeSource = join(dir, "oracle.c"),
      native = join(dir, arch);
    const counts = names.map((name) => (name === "stack_phi" ? 3 : 1));
    writeFileSync(
      nativeSource,
      `
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
${names.map((name) => "extern uint64_t held_" + name + "(uint64_t,uint64_t,uint64_t);").join("\n")}
int main(void) {
  uint64_t (*run[])(uint64_t,uint64_t,uint64_t)={${names.map((n) => "held_" + n).join(",")}};
  uint64_t values[]={${values.map((v) => hex(v) + "ULL").join(",")}};
  uint64_t selectors[]={0ULL,1ULL,0x100000000ULL};
  unsigned counts[]={${counts.join(",")}};
  for(unsigned f=0; f<${names.length}; ++f)
    for(unsigned i=0; i<${values.length}; ++i)
      for(unsigned j=0; j<${values.length}; ++j)
        for(unsigned s=0;s<counts[f];++s)
          printf("%" PRIx64 "\\n",run[f](values[i],values[j],selectors[s]));
  return 0;
}`,
    );
    command("/usr/bin/clang", [
      "-arch",
      arch,
      nativeSource,
      obj,
      extra,
      "-o",
      native,
    ]);
    const oracle = command(native, []).trim().split("\n");
    let completed = 0;
    for (const [i, row] of rows.entries()) {
      const carriers =
        arch === "arm64"
          ? [
              ["x0", "w0"],
              ["x1", "w1"],
              ["x2", "w2"],
            ]
          : [
              ["rdi", "edi"],
              ["rsi", "esi"],
              ["rdx", "edx"],
            ];
      for (const a of values)
        for (const b of values)
          for (const selector of [0n, 1n, 1n << 32n].slice(0, counts[i])) {
            const args = [a, b, selector];
            const input = Object.fromEntries(
              row.program.inputs.map((key) => {
                const position = carriers.findIndex((set) => set.includes(key));
                assert(position >= 0);
                return [
                  key,
                  hex(BigInt.asUintN(row.program.width, args[position])),
                ];
              }),
            );
            const m = new ScalarMachine(row.program, input);
            const run = m.run(40);
            assert.equal(run.status, "returned", row.name);
            assert.equal(
              run.result,
              "0x" + oracle[completed++],
              JSON.stringify({ arch, fn: row.name, input }),
            );
          }
    }
    assert.equal(completed, oracle.length);
    const pick = (name) => rows.find((row) => row.name === name);
    const p = pick("stack_phi").program;
    const args = Object.fromEntries(
      p.inputs.map((key) => [key, "0xfedcba9876543211"]),
    );
    const replay = new ScalarMachine(p, args, { symbolic: true });
    const afterStore = [...p.operations.values()].find(
      (row) => row.op === "store.bytes",
    );
    const stop = hex(
      BigInt(afterStore.address) +
        BigInt(p.instructions.get(afterStore.address).size),
    );
    const prefix = replay.run(40, stop);
    assert.equal(
      prefix.trace.at(-1).memory.filter((m) => m.access === "write").length,
      8,
    );
    assert.equal(Object.keys(prefix.trace.at(-1).changes).length, 8);
    const saved = replay.createCheckpoint();
    const first = replay.run(40);
    replay.restoreCheckpoint(saved);
    const second = replay.run(80);
    assert.equal(second.result, first.result);
    assert.deepEqual(second.registers, first.registers);
    assert.deepEqual(
      second.trace.slice(first.trace.length),
      first.trace.slice(prefix.trace.length),
    );
    assert(second.expressions.some((n) => n.op === "extract.byte"));
    assert(second.expressions.some((n) => n.op === "assemble.bytes"));
    for (const name of ["logical_unsigned", "logical_signed"]) {
      const program = pick(name).program;
      const m = new ScalarMachine(
        program,
        Object.fromEntries(
          program.inputs.map((key) => [key, "0x8000000000000001"]),
        ),
        { symbolic: true },
      );
      const result = m.run(40);
      const expression = result.expressions.find((n) => n.predicateFlags);
      assert.equal(expression.operandWidth, 64);
      assert.equal(expression.width, 1);
      assert.equal(
        expression.predicateArchitecture,
        arch === "arm64" ? "arm64" : "x86",
      );
      assert.equal(
        expression.predicateFlags,
        arch === "arm64" ? "arm-logical" : "x86-logical",
      );
      assert(
        result.expressions.some(
          (n) => n.op === "select" && n.operands[0] === expression.id,
        ),
      );
    }
    function reject(name, op, mutate, reason) {
      const { source, address } = pick(name),
        changed = structuredClone(source);
      const row = changed.functions
        .find((f) => f.address === address)
        .semantic.ir.find((i) => i.op === op);
      mutate(row);
      assert.throws(() => compileScalar(changed, address), reason);
    }
    reject(
      "signed",
      "select",
      (r) => {
        r.predicateFlags = "unknown";
      },
      /flag producer/,
    );
    reject(
      "signed",
      "select",
      (r) => {
        delete r.predicateFlags;
        delete r.predicateBits;
        delete r.predicateArchitecture;
      },
      /missing/,
    );
    reject(
      "signed",
      "add",
      (r) => {
        r.writeEffects[0].op = "invented";
      },
      /write effect/,
    );
    reject(
      "signed",
      "add",
      (r) => {
        r.writeEffects.pop();
      },
      /effect list/,
    );
    reject(
      "splice",
      "store.bytes",
      (r) => {
        r.writeEffects[1].operands[1] = "#0";
      },
      /byte-stack write/,
    );
    reject(
      "splice",
      "assemble.bytes",
      (r) => {
        r.operands.reverse();
      },
      /byte-stack layout/,
    );
    measurements.push({
      arch,
      modeledFunctions: rows.length,
      machineComparisons: completed,
      unknownOrMalformedDeclined: 6,
      checkpointReplay: true,
      flagExpressionWidths: true,
    });
  }
  console.log(JSON.stringify(measurements, null, 2));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
