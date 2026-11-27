import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { analyzePython } from "../Sources/GhostPython/analyze.mjs";
import { PythonBytecodeError } from "../Sources/GhostPython/marshal.mjs";

const fixture = (name) =>
  new URL("../fixtures/python/" + name, import.meta.url);
const readFixture = (name) => readFileSync(fixture(name));
const dir = mkdtempSync(join(tmpdir(), "ghost-python-"));
let instructionCount = 0;
let truncations = 0;
let mutations = 0;
let compilerRuns = 0;

function compare(bytes, oracle) {
  const report = analyzePython(bytes);
  assert.equal(report.info.version, oracle.version.slice(0, 2).join("."));
  assert.equal(report.functions.length, oracle.functions.length);
  for (const [index, fn] of report.functions.entries()) {
    const expected = oracle.functions[index];
    assert.equal(fn.id, "f" + index);
    assert.equal(fn.name, expected.name);
    if (expected.qualifiedName !== null)
      assert.equal(fn.qualifiedName, expected.qualifiedName);
    assert.equal(fn.firstLine, expected.firstLine);
    assert.equal(fn.constants.length, expected.constants);
    assert.deepEqual(fn.variables, {
      locals: expected.locals,
      free: expected.free,
      cells: expected.cells,
    });
    assert.deepEqual(fn.exceptions, expected.exceptions);
    const actual = fn.instructions.map((row) => {
      assert.equal(row.fileOffset, fn.fileOffset + row.offset);
      assert.equal(row.opcode, bytes[row.fileOffset]);
      return {
        mnemonic: row.mnemonic,
        offset: row.offset,
        argument: row.argument,
        target: row.targetOffset ?? null,
        line: row.line,
        endLine: row.endLine ?? null,
        startColumn: row.startColumn ?? null,
        endColumn: row.endColumn ?? null,
      };
    });
    assert.deepEqual(
      actual,
      expected.instructions,
      fn.name + " instruction oracle",
    );
    instructionCount += actual.length;
  }
  return report;
}

function compile(executable, source, mode, opt = 0) {
  const path = join(dir, "test.pyc");
  const result = spawnSync(
    executable,
    ["tests/python_oracle.py", source, path, mode, String(opt)],
    {
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  compilerRuns++;
  return { bytes: readFileSync(path), oracle: JSON.parse(result.stdout) };
}

function seedReportStress(bytes) {
  for (let truncated = 0; truncated < bytes.length; truncated++) {
    assert.throws(
      () => analyzePython(bytes.subarray(0, truncated)),
      PythonBytecodeError,
    );
    truncations++;
  }
  let seed = 0x6c89123a;
  for (let iteration = 0; iteration < 150; iteration++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const position = seed % bytes.length;
    const mutated = Buffer.from(bytes);
    mutated[position] ^= 1 << (seed >>> 29);
    try {
      const report = analyzePython(mutated);
      assert(["analyzed", "partial"].includes(report.info.status));
      assert(report.info.instructions <= 16000);
    } catch (error) {
      assert(error instanceof PythonBytecodeError, error.stack);
    }
    mutations++;
  }
}

try {
  for (const version of ["39", "311"]) {
    const bytes = readFixture("scope" + version + ".pyc");
    const oracle = JSON.parse(readFixture("scope" + version + ".dis.json"));
    const report = compare(bytes, oracle);
    assert.equal(report.info.header.invalidation, "checked-hash");
    assert(
      report.constants.some(
        (row) =>
          row.kind === "integer" &&
          row.value === 0x123456789abcdef0123456789abcden.toString(),
      ),
    );
    assert(
      report.constants.some(
        (row) => row.kind === "string" && row.value === "λ\u2603\ud800",
      ),
    );
    assert(
      report.constants.some(
        (row) => row.kind === "complex" && row.value.imaginary.decimal === "2",
      ),
    );
    assert(
      report.constants.some(
        (row) => row.kind === "bytes" && row.hexPreview === "0080ff",
      ),
    );
    const reference = report.constants.find(
      (row) => row.kind === "code" && row.name === "closure",
    );
    assert.equal(
      report.functions.find((fn) => fn.name === "closure").id,
      reference.codeFunctionId,
    );
    const affine = report.functions.find((fn) => fn.name === "affine");
    assert.equal(affine.pseudocode.status, "straight-line");
    assert.equal(affine.signature.positional, 2);
    assert.equal(affine.signature.positionalOnly, 1);
    assert.equal(affine.signature.keywordOnly, 1);
    const inner = report.functions.find((fn) => fn.name === "inner");
    assert.equal(inner.variables.free[0], "captured");
    assert.equal(inner.pseudocode.status, "unavailable");
    assert(inner.cfg.edges.some((row) => row.kind === "branch"));
    const resilient = report.functions.find((fn) => fn.name === "resilient");
    if (version === "39") {
      assert.equal(resilient.cfg.status, "partial");
      assert(
        resilient.instructions.some((row) => row.flow === "handler-setup"),
      );
    } else {
      assert(
        resilient.cfg.edges.some(
          (row) => row.kind === "exception" && row.confidence === "possible",
        ),
      );
    }
    const generator = report.functions.find((fn) => fn.name === "sampled");
    assert(
      generator.cfg.edges.some(
        (row) => row.kind === "resume" && row.confidence === "possible",
      ),
    );
    seedReportStress(bytes);

    const malformed = Buffer.from(bytes);
    malformed[4] = 7;
    assert.throws(() => analyzePython(malformed), /invalidation flag/);
    assert.throws(
      () => analyzePython(Buffer.concat([bytes, Buffer.of(0)])),
      /trailing payload/,
    );
  }

  const host = process.env.GHOST_PYTHON39 ?? "python3";
  const runtime = spawnSync(
    host,
    ["-c", "import sys; print('.'.join(map(str,sys.version_info[:2])))"],
    {
      encoding: "utf8",
      timeout: 5000,
    },
  );
  const extended = join(dir, "extended.py");
  writeFileSync(
    extended,
    "def tall(flag):\n    if flag:\n" +
      Array.from({ length: 320 }, (_, n) => "        tmp = " + n + "\n").join(
        "",
      ) +
      "    return 42\n",
  );
  const runtimes = [
    runtime.status === 0 && runtime.stdout.trim() === "3.9" ? host : null,
    process.env.GHOST_PYTHON311,
  ];
  for (const executable of runtimes.filter(Boolean)) {
    const first = compile(executable, "fixtures/python/scope.py", "timestamp");
    assert.equal(
      compare(first.bytes, first.oracle).info.header.invalidation,
      "timestamp",
    );
    const second = compile(executable, extended, "unchecked-hash", 2);
    const report = compare(second.bytes, second.oracle);
    assert.equal(report.info.header.invalidation, "unchecked-hash");
    assert(
      report.functions[1].instructions.some(
        (row) => row.mnemonic === "EXTENDED_ARG",
      ),
    );
  }

  console.log(
    `GhostPython verified ${instructionCount} opcode, argument and source records against CPython dis`,
  );
  console.log(
    `GhostPython rejected all ${truncations} truncated prefixes and handled ${mutations} seeded mutations`,
  );
  console.log(
    `GhostPython ran ${compilerRuns} live compiler differential fixtures plus both checked-in compiler oracles`,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
