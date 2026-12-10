import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { analyzeSource } from "../Sources/GhostLua/source.mjs";

const bytes = readFileSync(
  new URL("../fixtures/lua-source.lua", import.meta.url),
);
const profiles = ["5.1", "5.2", "5.3", "5.4", "LuaJIT"];
function parse(text, version = "auto") {
  return analyzeSource(Buffer.from(text), { version });
}

for (const version of profiles) {
  const report = analyzeSource(bytes, { version });
  assert.equal(report.info.status, "parsed");
  assert.equal(report.info.version, version);
  assert.equal(report.info.parserDialect, version);
  assert.deepEqual(analyzeSource(bytes, { version }), report);
  const functions = new Map(report.functions.map((fn) => [fn.name, fn]));
  assert.deepEqual(
    [...functions.keys()],
    ["<chunk>", "make_counter", "tick", "dispatch"],
  );
  assert.equal(functions.get("tick").upvalues[0].name, "count");
  assert.equal(
    functions.get("tick").upvalues[0].owner,
    functions.get("make_counter").id,
  );
  assert(
    report.xrefs.some(
      (ref) =>
        ref.kind === "upvalue" &&
        ref.access === "write" &&
        ref.name === "count",
    ),
  );
  assert(
    report.xrefs.some(
      (ref) =>
        ref.kind === "local" && ref.name === "done" && ref.access === "read",
    ),
  );
  assert(
    report.callGraph.some(
      (call) => call.target === functions.get("dispatch").id,
    ),
  );
  assert(
    report.callGraph.some(
      (call) => call.target === null && call.name === "step",
    ),
  );
  assert.equal(report.dispatchCandidates[0].alternatives, 4);
  assert(
    report.transformations.some((edit) => edit.kind === "fold-fresh-table"),
  );
  assert(
    report.transformations.some(
      (edit) => edit.kind === "remove-unreachable-body",
    ),
  );
  assert(
    report.transformations.some(
      (edit) => edit.kind === "remove-self-assignment",
    ),
  );
  assert(!report.simplifiedSource.includes("9999"));
  assert(report.simplifiedSource.includes('"Ghost"'));
  assert(report.simplifiedSource.includes('"Lua"'));
  assert.equal(
    report.simplifiedSource.split("\n").length,
    bytes.toString().split("\n").length,
  );
  assert(
    report.ast.every(
      (node) =>
        node.parent === null ||
        report.ast.some((parent) => parent.id === node.parent),
    ),
  );
  assert(
    functions
      .get("dispatch")
      .cfg.edges.some(
        (edge) => edge.kind === "true" && edge.feasible === false,
      ),
  );
  assert(
    functions
      .get("dispatch")
      .cfg.nodes.some((node) => node.reachable === false),
  );
  assert(
    report.tokens.every(
      (token) =>
        bytes.subarray(token.start, token.end).toString("utf8") === token.raw,
    ),
  );
}
const unicode = parse('return #"🧪" + 2, "\\255", [=[é]=]');
assert.match(unicode.simplifiedSource, /return\s+6\s*,/);
assert(
  unicode.constants.some(
    (constant) => constant.bytes === "ff" && constant.byteLength === 1,
  ),
);
assert(
  unicode.constants.some(
    (constant) => constant.bytes === "c3a9" && constant.byteLength === 2,
  ),
);
const longString = parse("return #[=[a\r\nb]=], [=[a\n\rb]=], [=[\ra\rb]=]");
assert.match(longString.simplifiedSource, /return\s+3/);
assert(
  longString.constants.every(
    (k) => k.kind !== "string" || k.bytes === "610a62",
  ),
);
assert.equal(
  parse("return [" + "=".repeat(129) + "[x").info.status,
  "unparsed",
);
const legacy = parse("local goto = 2; return goto");
assert.equal(legacy.info.parserDialect, "5.1");
assert.equal(legacy.info.status, "parsed");
assert.equal(parse("return 5 // 2", "5.2").info.status, "unparsed");
const attributes = parse("local a <const> = 2; return a", "5.4");
assert(
  attributes.bindings.some(
    (binding) => binding.name === "a" && binding.attribute === "const",
  ),
);
assert.equal(
  parse("local a <mutable> = 2; return a", "5.4").info.status,
  "unparsed",
);
const labeled = parse("::again:: do goto again end", "5.3");
assert.equal(labeled.functions[0].cfg.closed, false);
assert(labeled.functions[0].cfg.nodes.every((node) => node.reachable === null));
const reassign = parse("local function f() end; f = replacement; f()");
assert(reassign.callGraph.every((call) => call.target === null));
const closure = parse(
  "local x=1; local function a() return function() return x, unknown end end",
);
assert.deepEqual(
  closure.functions.slice(1).map((fn) => fn.upvalues.map((up) => up.name)),
  [
    ["x", "_ENV"],
    ["x", "_ENV"],
  ],
);
const method = parse("function T:m(x) return self, x end");
assert.equal(method.functions[1].name, "T:m");
assert.deepEqual(method.functions[1].parameters, ["self", "x"]);
assert(method.xrefs.some((ref) => ref.name === "self" && ref.kind === "local"));
assert.equal(
  parse("local f = function(x return 1 end").info.status,
  "unparsed",
);
assert.equal(
  parse("local x = " + "(".repeat(2000) + "1" + ")".repeat(2000)).info.status,
  "unparsed",
);
assert.throws(() => analyzeSource(Buffer.alloc(512 * 1024 + 1)), /budget/);
// Invalid characters are syntax diagnostics, not reader failures, and the
// automatic profile still reaches the LuaJIT identifier grammar.
for (const [text, line, column] of [
  ["$", 1, 1],
  ["local x = 1 @ 2", 1, 13],
  ["--[==[ a\n]] ]==] -- x\r\n  $ = 1", 3, 3],
]) {
  const report = parse(text);
  assert.equal(report.info.status, "unparsed");
  assert.deepEqual(
    report.diagnostics.map((d) => [d.dialect, d.line, d.column]),
    ["5.4", "5.1", "LuaJIT"].map((dialect) => [dialect, line, column]),
  );
  assert.match(report.diagnostics[0].message, /unexpected symbol/);
}
// luaparse keeps its lookahead between parses. A diagnostic must not name a
// token from an earlier, unrelated source.
const invalidReport = JSON.stringify(parse("x = 1 @"));
parse("local unrelated_name = 42");
assert.equal(JSON.stringify(parse("x = 1 @")), invalidReport);
const extended = parse("local caf\xe9 = 1\nreturn caf\xe9");
assert.equal(extended.info.status, "parsed");
assert.equal(extended.info.parserDialect, "LuaJIT");

let rng = 0xb7fa1202;
const rnd = (n) => {
  rng = (Math.imul(1664525, rng) + 1013904223) >>> 0;
  return rng % n;
};
for (let trial = 0; trial < 120; trial++) {
  const mutated = Buffer.from(bytes);
  for (let edit = 0; edit < 4; edit++) mutated[rnd(mutated.length)] = rnd(256);
  const report = analyzeSource(mutated);
  assert(["parsed", "partial", "unparsed"].includes(report.info.status));
  assert(
    report.tokens.every(
      (token) => token.start >= 0 && token.end <= mutated.length,
    ),
  );
}
console.log("Passed 120 seeded source mutations and parser provenance checks");
const jitName = parse("local café = 1; return café", "LuaJIT");
assert.equal(
  jitName.bindings.find((binding) => binding.kind === "local").name,
  "café",
);
const atom = () => rnd(97).toString();
const expression = (n) => {
  if (n === 0) return atom();
  return (
    "(" +
    expression(n - 1) +
    " " +
    ["+", "-", "*"][rnd(3)] +
    " " +
    expression(n - 1) +
    ")"
  );
};
const generated = Buffer.from(
  "return " + Array.from({ length: 128 }, () => expression(3)).join(", "),
);
const testDirectory = mkdtempSync(join(tmpdir(), "ghost-lua-source-"));
try {
  const cases = [
    [bytes, "closure and dispatch"],
    [generated, "128 arithmetic expressions"],
    [
      Buffer.from("return " + Array.from({ length: 128 }, (_, i) => "(" + (i + 1) + " + 7) * 3").join(", ")),
      "128 positive arithmetic expressions",
    ],
    [
      Buffer.from("return #[=[a\r\nb]=], [=[a\n\rb]=]"),
      "long-string newline normalization",
    ],
  ];
  for (const argument of process.argv.slice(2)) {
    const split = argument.indexOf("=");
    const version = argument.slice(0, split),
      runtime = resolve(argument.slice(split + 1));
    assert(
      profiles.includes(version),
      "Expected a supported-dialect=interpreter argument",
    );
    // Only the authored fixture and generated primitive arithmetic are evaluated.
    // The analyzer itself never starts a Lua runtime.
    const entry = join(testDirectory, "driver.lua");
    writeFileSync(entry, "print(assert(loadfile(arg[1]))())\n");
    for (const [source, name] of cases) {
      const report = analyzeSource(source, { version });
      if (version === "5.1" && name === "128 arithmetic expressions") {
        // Seeded expression #9 multiplies zero by a negative number. Its
        // 5.1 constant-pool sign can depend on other return expressions.
        assert.equal(report.info.status, "partial");
        assert(report.diagnostics.some(item => item.kind === "simplify" && item.message.includes("signed zeros")));
        assert.equal(report.transformations.length, 0);
        assert.equal(report.simplifiedSource, source.toString());
      } else {
        assert.equal(report.info.status, "parsed");
        assert(report.transformations.length > 0);
      }
      const run = (fileName, contents) => {
        const path = join(testDirectory, fileName);
        writeFileSync(path, contents);
        return execFileSync(runtime, [entry, path], {
          encoding: "utf8",
          timeout: 2000,
        });
      };
      const actual = run("summary.lua", report.simplifiedSource);
      const expected = run("original.lua", source);
      assert.equal(actual, expected);
      if (name === "128 positive arithmetic expressions") {
        assert.deepEqual(actual.trim().split("\t").map(Number),
          Array.from({ length: 128 }, (_, i) => (i + 8) * 3));
      }
      if (name === "closure and dispatch")
        assert.equal(actual, "Ghost Lua\t10\t14\t24\t18\t41\t81\n");
      console.log(version, name, "matched the trusted interpreter");
    }
  }
} finally {
  rmSync(testDirectory, { recursive: true, force: true });
}

const repeated = Buffer.from(
  Array.from({ length: 300 }, (_, i) => "local v" + i + "=(15+49)*2\n").join(
    "",
  ),
);
const samples = [];
for (let i = 0; i < 10; i++) {
  const start = performance.now();
  assert(analyzeSource(repeated).transformations.length === 300);
  samples.push(performance.now() - start);
}
samples.sort((a, b) => a - b);
console.log(
  JSON.stringify({
    suite: "GhostLua source",
    sourceProfiles: profiles.length,
    corpusBytes: bytes.length,
    benchmarkBytes: repeated.length,
    benchmarkMedianMs: +((samples[4] + samples[5]) / 2).toFixed(2),
  }),
);
