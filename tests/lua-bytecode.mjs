import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyzeBytecode } from "../Sources/GhostLua/bytecode.mjs";

const fixture = (name) => readFileSync(join("fixtures/lua-bytecode", name));
const dialects = [
  ["lua-5.1.5", "5.1"],
  ["lua-5.2.4", "5.2"],
  ["lua-5.3.6", "5.3"],
  ["lua-5.4.8", "5.4"],
  ["luajit-2.0", "LuaJIT 2.0"],
  ["luajit-2.1", "LuaJIT 2.1"],
];
function assertReport(report, input) {
  const functions = new Map(report.functions.map((fn) => [fn.id, fn]));
  assert(functions.has(report.info.root));
  for (const fn of report.functions) {
    assert(fn.parent === null || functions.has(fn.parent));
    for (const child of fn.children)
      assert.equal(functions.get(child).parent, fn.id);
    const pc = new Set(fn.instructions.map((i) => i.pc));
    const blocks = new Set(fn.cfg.nodes.map((n) => n.id));
    assert(fn.cfg.entry === null || blocks.has(fn.cfg.entry));
    for (const node of fn.cfg.nodes) assert(pc.has(node.startPc));
    for (const edge of fn.cfg.edges)
      assert(blocks.has(edge.from) && blocks.has(edge.to));
    for (const i of fn.instructions) {
      assert(i.offset >= fn.range.start && i.offset + 4 <= fn.range.end);
      assert(fn.range.end <= input.length);
      assert.equal(
        i.raw,
        input.readUInt32LE(i.offset).toString(16).padStart(8, "0"),
      );
      for (const { target } of i.successors) assert(pc.has(target));
    }
  }
}
function actualOpcodes(report) {
  const result = [];
  const include = (fn) => {
    const ops = fn.instructions.map((i) =>
      i.opcode === "CAPTURE"
        ? i.opcodeNumber === 0
          ? "MOVE"
          : "GETUPVAL"
        : i.opcode,
    );
    result.push(ops);
  };
  const isJit = report.info.version.startsWith("LuaJIT");
  // Lua lists prototypes preorder. LuaJIT's bytecode listing emits postorder.
  function visit(id) {
    const fn = report.functions.find((fn) => fn.id === id);
    if (!isJit) include(fn);
    const children = isJit ? fn.children.slice().reverse() : fn.children;
    children.forEach(visit);
    if (isJit) include(fn);
  }
  visit(report.info.root);
  return result;
}
function compileListings(out, isJit) {
  const sections = out
    .trim()
    .split(
      isJit
        ? /^-- BYTECODE -- .+$/m
        : /^(?:main|function) <.+> \(\d+ instructions?\b.*$/m,
    );
  return sections
    .slice(1)
    .map((s) =>
      [
        ...s.matchAll(
          isJit ? /^\d{4}\s+(?:=>\s+)?(\w+)/gm : /^\s+\d+\t\[[^\]]*\]\t(\w+)/gm,
        ),
      ].map((m) => m[1]),
    );
}
const compilerRoot = process.env.GHOST_LUA_COMPILERS;
let differential = 0;
let prefixes = 0;
let mutations = 0;
let entropy = 73097;
const random = () => {
  entropy ^= entropy << 13;
  entropy ^= entropy >>> 17;
  entropy ^= entropy << 5;
  return entropy >>> 0;
};
for (const [name, version] of dialects) {
  const full = fixture(name + ".luac");
  const report = analyzeBytecode(full);
  const stripped = analyzeBytecode(fixture(name + "-stripped.luac"));
  assertReport(report, full);
  assert.equal(report.info.version, version);
  assert.equal(report.info.stripped, false);
  assert.equal(stripped.info.stripped, true);
  assert.equal(report.info.prototypeCount, 4);
  assert.deepEqual(report.diagnostics, [], name);
  assert.deepEqual(actualOpcodes(report), actualOpcodes(stripped), name);
  const closure = report.functions.find((fn) => fn.range.startLine === 4);
  assert.deepEqual(closure.upvalues.map((uv) => uv.name).sort(), [
    "greeting",
    "n",
  ]);
  assert(closure.upvalues.some((uv) => uv.mode === "stack"));
  assert(closure.upvalues.some((uv) => uv.mode === "upvalue"));
  assert(
    report.functions.some((fn) =>
      fn.cfg.edges.some((e) => e.kind.startsWith("loop")),
    ),
  );
  assert(
    report.callGraph.some((call) => call.to !== null),
    "expected a block-local closure call",
  );
  assert(report.xrefs.some((r) => r.kind === "constant"));
  if (version === "5.4") {
    const op = closure.instructions.find((i) => i.opcode === "ADD");
    assert.equal(op.ir.operation, "add");
    assert.deepEqual(
      op.successors.map((e) => e.kind),
      ["metamethod", "fast-path"],
    );
    assert.equal(closure.instructions[op.ir.fallbackPc].fallbackOf, op.pc);
    assert.equal(closure.pseudocode.status, "modeled");
  }

  const constants = analyzeBytecode(fixture(name + "-constants.luac"));
  const pool = constants.functions.flatMap((fn) => fn.constants);
  assert(pool.some((k) => k.type === "string" && k.bytesHex === "610062"));
  assert(pool.some((k) => k.type === "number" && k.value === 370.25));
  if (version === "5.3" || version === "5.4") {
    assert(
      pool.some((k) => k.type === "integer" && k.value === "9007199254740993"),
    );
  }
  if (compilerRoot) {
    const jit = name.startsWith("luajit");
    const src = join(
      compilerRoot,
      jit ? "LuaJIT-" + name.slice(7) : name,
      "src",
    );
    const env = {
      ...process.env,
      ...(jit ? { LUA_PATH: join(src, "?.lua") + ";;" } : {}),
    };
    for (const [suffix, reference] of [
      [".luac", report],
      ["-constants.luac", constants],
    ]) {
      const args = [
        ...(jit ? ["-bl"] : ["-l", "-p"]),
        join("fixtures/lua-bytecode", name + suffix),
      ];
      const listing = execFileSync(join(src, jit ? "luajit" : "luac"), args, {
        env,
        encoding: "utf8",
        timeout: 5000,
      });
      assert.deepEqual(
        actualOpcodes(reference),
        compileListings(listing, jit),
        name + suffix,
      );
      differential++;
    }
  }
  for (let i = 0; i < full.length; i++) {
    assert.throws(
      () => analyzeBytecode(full.subarray(0, i)),
      /chunk|signature|layout|size|length|range|offset/i,
    );
    prefixes++;
  }
  for (let n = 0; n < 100; n++) {
    const edited = Buffer.from(full);
    edited[random() % edited.length] ^= 1 << random() % 8;
    try {
      const mutated = analyzeBytecode(edited);
      // The endian byte is one of the mutated fields. The standard fixture's
      // integer sentinel or serialized counts independently reject incompatible edits.
      assertReport(mutated, edited);
    } catch (error) {
      if (error instanceof assert.AssertionError) throw error;
      assert.match(error.message, /Lua bytecode|Lua chunk signature/);
    }
    mutations++;
  }
}
assert.throws(() => analyzeBytecode(Buffer.from([6, 3, 0, 0])), /Luau/);
assert.throws(
  () =>
    analyzeBytecode(
      Buffer.concat([fixture("lua-5.4.8.luac"), Buffer.alloc(1)]),
    ),
  /trailing bytes/,
);
console.log(
  "GhostLua: 18 compiler chunks, " +
    prefixes +
    " truncated prefixes, " +
    mutations +
    " seeded mutations, " +
    differential +
    " live compiler listing comparisons.",
);
