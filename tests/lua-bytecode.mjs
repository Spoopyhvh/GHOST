import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

// These chunks were compiled from the checked-in arity fixture. Observe argument
// and return arity separately; open variants retain unresolved stack effects.
for (const [name, version] of dialects.filter(([name]) =>
  name.startsWith("lua-"),
)) {
  const bytes = fixture(name + "-arity.luac");
  const report = analyzeBytecode(bytes);
  assertReport(report, bytes);
  assert.deepEqual(report.diagnostics, []);
  const [main, pair, pass] = report.functions;
  const fixed = main.instructions.find((i) => i.opcode === "CALL");
  assert.equal(fixed.ir.operation, "call");
  assert.equal(fixed.ir.argumentCount, 3);
  assert.equal(fixed.ir.resultCount, 2);
  assert.deepEqual(fixed.ir.outputs, [
    { kind: "register-range", index: fixed.fields.a, count: 2 },
  ]);
  const read = pair.instructions.find((i) => i.opcode === "VARARG");
  assert.equal(read.ir.operation, "read-varargs");
  assert.equal(read.ir.count, 2);
  assert.equal(read.ir.missing, "nil");
  assert(
    pair.pseudocode.lines.some((line) =>
      line.text.includes("vararg values (pad with nil)"),
    ),
  );
  assert(
    pass.instructions.some(
      (i) => i.opcode === "VARARG" && i.ir?.operation === "read-open-varargs",
    ),
  );
  assert(
    pass.pseudocode.lines.some((line) =>
      line.text.includes("[all varargs]"),
    ),
  );
  if (version === "5.4") {
    const layout = pair.instructions[0];
    assert.equal(layout.ir.operation, "prepare-varargs");
    assert.deepEqual(layout.ir.inputs, [{ kind: "immediate", value: 1 }]);
    const arrayWrite = main.instructions.find((i) => i.opcode === "SETLIST");
    assert.equal(arrayWrite.ir.operation, "set-array-prefix");
    assert.equal(arrayWrite.ir.start, 1);
    assert.equal(arrayWrite.ir.count, 3);
    assert(main.pseudocode.lines.some((line) => line.text.includes("[1..3]")));
    const oversized = Buffer.from(bytes);
    const badCall = (oversized.readUInt32LE(fixed.offset) | (0xff << 16)) >>> 0;
    oversized.writeUInt32LE(badCall, fixed.offset);
    const malformedCall =
      analyzeBytecode(oversized).functions[0].instructions[fixed.pc];
    assert.equal(malformedCall.semantics, "unresolved");
    assert.equal(malformedCall.ir, undefined);

    if (compilerRoot) {
      const dir = mkdtempSync(join(tmpdir(), "ghost-setlist-"));
      try {
        const source = join(dir, "list.lua"),
          chunk = join(dir, "list.luac");
        writeFileSync(
          source,
          "return {" +
            Array.from({ length: 301 }, (_, i) => i + 1).join(",") +
            "}",
        );
        execFileSync(
          join(compilerRoot, name, "src/luac"),
          ["-o", chunk, source],
          { timeout: 5000 },
        );
        const extended = analyzeBytecode(readFileSync(chunk)).functions[0]
          .instructions;
        const stores = extended.filter((i) => i.opcode === "SETLIST");
        assert(stores.some((i) => i.fields.k === 1 && i.ir.start > 256));
        let next = 1;
        for (const item of stores) {
          assert.equal(item.ir.start, next);
          next += item.ir.count;
        }
        assert.equal(next, 302);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }
  const openTail = pass.instructions.find((i) => i.opcode === "TAILCALL");
  assert.equal(openTail.fields.b, 0);
  assert.equal(openTail.ir.operation, "tail-call");
  assert.equal(openTail.ir.argumentCount, null);
  assert.equal(openTail.ir.inputs.at(-1).kind, "open-range");
  // Set a fixed count in the existing stock encoding. This modified fixture
  // checks the decoder only and is never loaded by a Lua runtime.
  const fixedBytes = Buffer.from(bytes);
  const countShift = version === "5.4" ? 16 : 23;
  fixedBytes.writeUInt32LE(
    (Number.parseInt(openTail.raw, 16) | (2 << countShift)) >>> 0,
    openTail.offset,
  );
  const fixedTail =
    analyzeBytecode(fixedBytes).functions[2].instructions[openTail.pc];
  assert.equal(fixedTail.ir.operation, "tail-call");
  assert.equal(fixedTail.ir.argumentCount, 1);
  assert.equal(fixedTail.ir.resultMode, "all");
  assert.deepEqual(fixedTail.successors, []);

  const incompatible = Buffer.from(fixedBytes);
  const incompatibleOffset =
    version === "5.4"
      ? openTail.offset
      : pass.instructions[openTail.pc + 1].offset;
  const incompatibleBit = version === "5.4" ? 15 : 23;
  incompatible.writeUInt32LE(
    (incompatible.readUInt32LE(incompatibleOffset) | (1 << incompatibleBit)) >>>
      0,
    incompatibleOffset,
  );
  const unresolvedTail =
    analyzeBytecode(incompatible).functions[2].instructions[openTail.pc];
  assert.equal(unresolvedTail.semantics, "unresolved");

  if (compilerRoot) {
    const dir = mkdtempSync(join(tmpdir(), "ghost-tailcall-"));
    try {
      const source = join(dir, "tail.lua");
      const chunk = join(dir, "tail.luac");
      writeFileSync(
        source,
        "local function target(a,b) return a,b,a+b end\n" +
          "local function bridge(callee,x,...) return callee(x,3) end\n" +
          "return bridge(target,7)\n",
      );
      execFileSync(
        join(compilerRoot, name, "src/luac"),
        ["-o", chunk, source],
        { timeout: 5000 },
      );
      const { functions } = analyzeBytecode(readFileSync(chunk));
      const bridge = functions.find((fn) => fn.variadic && fn.parameters === 2);
      const tail = bridge.instructions.find((i) => i.opcode === "TAILCALL");
      assert.equal(tail.ir.argumentCount, 2);
      assert.equal(tail.ir.resultMode, "all");
      assert(
        bridge.pseudocode.lines.some(
          (line) =>
            line.pc === tail.pc &&
            /return .*\[tail call, all results\]$/.test(line.text),
        ),
      );
      execFileSync(
        join(compilerRoot, name, "src/lua"),
        [
          "-e",
          "local a,b,c=assert(loadfile(os.getenv('GHOST_TAILCALL_FIXTURE')))(); " +
            "assert(a==7 and b==3 and c==10)",
        ],
        {
          env: { ...process.env, GHOST_TAILCALL_FIXTURE: source },
          timeout: 5000,
        },
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const checks =
      "local f=assert(loadfile('fixtures/lua-bytecode/arity.lua')); " +
      "local a,b,c,d,e,f,g=f(); assert(a==11 and b==2 and c==4 and d==11 and e==9 and f==11 and g==nil)";
    execFileSync(join(compilerRoot, name, "src/lua"), ["-e", checks], {
      timeout: 5000,
      stdio: "pipe",
    });
  }
}
console.log(
  "GhostLua: fixed calls and tail calls, open tuples, variadic slots and 5.4 table stores verified",
);
