import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { analyzeLua } from "../Sources/GhostLua/analyze.mjs";
import { wrapped, assemble } from "./virtual-fixtures.mjs";

const runtime =
  process.env.GHOST_TEST_LUAJIT ??
  path.join(
    process.env.GHOST_LUA_COMPILERS ?? ".deps/eclipse",
    "LuaJIT-2.1/src/luajit",
  );
// Execute the actual readable statements. The scaffold supplies only the VM
// intrinsics exercised here, including capture cells and open result tuples.
function executable(functions) {
  const chunks = ["local fn = {}"];
  for (const f of functions) {
    const body = [
      `fn.${f.id} = function(up, ...) local r, top = {}, -1`,
      `for i=0,${f.parameters.length - 1} do r[i]=select(i+1,...) end`,
    ];
    for (const block of f.cfg.nodes) {
      body.push("::L" + block.id + ":: do");
      for (const line of f.reconstruction.lines.filter(
        (l) => l.block === block.id,
      )) {
        const ins = f.instructions[line.pc - 1];
        if (ins.captures) {
          const cells = ins.captures.map(
            (c, i) =>
              `[${i}]={${c.kind === "register" ? "r" : "up"},${c.index}}`,
          );
          body.push(
            `local function closure(id) local cells={${cells.join(",")}}; local captured=setmetatable({}, {__index=function(_,i) local c=cells[i];return c[1][c[2]] end,__newindex=function(_,i,v) local c=cells[i];c[1][c[2]]=v end});return function(...) return fn[id](captured,...) end end`,
          );
        }
        body.push(line.text);
      }
      body.push("end");
    }
    chunks.push(...body, "end");
  }
  return chunks.join("\n") + "\nreturn fn." + functions[0].id + "({},...)";
}
const branch = {
  args: 2,
  constants: [0, "observed", 10, 20],
  code: [
    [3, 0, 4, 1, 4],
    [35, 0, 4],
    [2, 2, 3, 0, 2],
    [35, 0, 5],
    [2, 2, 4, 0, 2],
    [40, 1, 2, 2, 2],
    [124, 2],
  ],
};
const tuple = {
  code: [
    [14, 0],
    [64, 0, 0],
    [74, 0],
  ],
  children: [
    {
      constants: [1, 3],
      code: [
        [2, 0, 1, 0, 2],
        [2, 2, 2, 0, 2],
        [85, 0, 2],
      ],
    },
  ],
};
const shared = {
  args: 1,
  code: [
    [68, 1, 0, 1],
    [57, 0, 0],
    [68, 2, 1, 1],
    [57, 0, 0],
    [33, 1],
    [33, 2],
    [124, 2],
  ],
  children: [
    { constants: [1], code: [[20, 0, 0], [38, 0, 0, 1, 4], [47, 0, 0], [83]] },
    {
      code: [
        [20, 0, 0],
        [124, 0],
      ],
    },
  ],
};
function compare(spec, arg, expected, mutate = false) {
  const original = wrapped(assemble(spec));
  const report = analyzeLua(Buffer.from(original)).lua;
  assert.equal(
    report.info.virtualRecovery?.status,
    "decoded",
    report.info.virtualRecovery?.reason,
  );
  let lifted = executable(
    report.functions.filter((f) => f.kind === "virtual-prototype"),
  );
  if (mutate) {
    assert(lifted.includes(" <= "));
    lifted = lifted.replace(" <= ", " > ");
  }
  const runner = `local function pack(...) return {n=select("#",...),...} end
function store_all(r,a,...) local v=pack(...);for i=1,v.n do r[a+i-1]=v[i] end;return a+v.n-1 end
local function snapshot(src)
 local target={};local v=pack(assert(loadstring(src))(${arg},target));local parts={tostring(v.n)}
 for i=1,v.n do parts[#parts+1]=tostring(v[i]) end
 parts[#parts+1]=tostring(target.observed);print(table.concat(parts,",")) end
snapshot([====[${original}]====]);snapshot([====[${lifted}]====])`;
  const run = spawnSync(runtime, ["-"], {
    input: runner,
    encoding: "utf8",
    timeout: 3000,
  });
  if (run.error) throw run.error;
  assert.equal(run.status, 0, run.stderr);
  const [vm, translation] = run.stdout.trim().split("\n");
  assert.equal(vm, expected);
  return vm === translation;
}
assert(compare(branch, -1, "1,10,10"));
assert(compare(branch, 0, "1,10,10"));
assert(compare(branch, 1, "1,20,20"));
assert(compare(tuple, 0, "3,1,nil,3,nil"));
assert(compare(shared, 41, "1,42,nil"));
assert.equal(compare(branch, 0, "1,10,10", true), false);
console.log(
  "Original dispatcher and recovered Lua agree on branches, mutations, shared cells and nil tuples. Inverted comparison detected.",
);
