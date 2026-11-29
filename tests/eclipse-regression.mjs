import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { analyzeLua } from "../Sources/GhostLua/analyze.mjs";
import { analyzeBytecode } from "../Sources/GhostLua/bytecode.mjs";

const inspect = (text) => analyzeLua(Buffer.from(text)).lua;
const program = 'local p="a\\000"; local s=p.."9"; return s';
const original = inspect(program);
const edit = original.transformations.find(
  (e) => e.kind === "propagate-local-string",
);
assert(
  edit?.binding &&
    edit.definition &&
    program.slice(edit.start, edit.end) === edit.originalPreview,
);
for (const text of [
  'local p="a"; mutate();local s=p.."9"',
  'local p="a"; p={};local s=p.."9"',
  'local p=opaque();local s=p.."9"',
])
  assert(
    !inspect(text).transformations.some(
      (e) => e.kind === "propagate-local-string",
    ),
  );
const unicode = inspect('local a=require("étoile"); return a["日本"]');
assert.equal(unicode.relations.modules[0].module, "étoile");
assert.equal(unicode.relations.fields[0].field, "日本");
const r = inspect(
  'local a=require("x");local function inner(require) return require("y") end;a.x=3;return a.x',
).relations;
assert.deepEqual(
  r.modules.map((x) => x.module),
  ["x"],
);
assert.deepEqual(
  r.fields.map((x) => [x.field, x.access]),
  [
    ["x", "write"],
    ["x", "read"],
  ],
);
assert.equal(r.fields[0].base, r.fields[1].base);
assert.equal(
  analyzeLua(Buffer.from("local a=3+4;return a"), "luau").lua.transformations
    .length,
  0,
);
assert.equal(
  analyzeLua(Buffer.from([6, 3, 0]), "luau").lua.info.status,
  "unsupported",
);
assert.throws(() => analyzeLua(Buffer.from([27, 76])), /signature/);
const calls = inspect(
  "local function id(a) return a end;return id(7)",
).relations;
assert.equal(calls.argumentsAtCalls[0].type, "number");
assert.equal(calls.returnedCalls[0].possibleReturns.length, 1);
assert.equal(inspect("local function f(t) return t end;return f{}").relations.argumentsAtCalls[0].type,"table");
const bytes = fs.readFileSync(
  "fixtures/lua-bytecode/lua-5.4.8-open-tuples.luac",
);
const root = analyzeBytecode(bytes).functions[0];
const bad = Buffer.from(bytes),
  pc0 = root.instructions[0].offset;
assert(
  root.instructions.length < 128 &&
    bad[pc0 - 1] === 128 + root.instructions.length,
);
bad[pc0 - 3] = 0xff;
assert.throws(() => analyzeBytecode(bad), /variadic frame flags/);
const fixtures = fs.readFileSync(
  "fixtures/lua-bytecode/lua-5.4.8-capture-cells.luac",
);
const caps = analyzeBytecode(fixtures).functions.find(
  (f) => f.children.length === 5,
);
assert.equal(caps.reconstruction.status, "declined");
const trees = process.env.GHOST_LUA_COMPILERS;
assert(trees);
for (const dialect of [
  "lua-5.1.5",
  "lua-5.2.4",
  "lua-5.3.6",
  "lua-5.4.8",
  "LuaJIT-2.0",
  "LuaJIT-2.1",
]) {
  const exe = path.join(
    trees,
    dialect,
    "src",
    dialect.startsWith("LuaJIT") ? "luajit" : "lua",
  );
  for (const text of [program, original.simplifiedSource]) {
    execFileSync(exe, ["-"], {
      input:
        "local function f() " +
        text +
        ' end; local s=f(); assert(#s==3 and string.byte(s,2)==0 and s=="a\\0009")',
      env: { LANG: "C", PATH: "/usr/bin:/bin" },
      timeout: 3000,
    });
  }
}
console.log(
  "Six runtime string-byte oracles, propagation barriers, shadowed module loader, table evidence, invalid frame flags and mutable-capture refusal passed.",
);
