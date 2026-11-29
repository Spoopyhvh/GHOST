// Only generated programs and their rendered counterparts reach a reference VM.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { analyzeBytecode } from "../Sources/GhostLua/bytecode.mjs";

const root = process.env.GHOST_LUA_COMPILERS;
if (!root) throw Error("Set GHOST_LUA_COMPILERS to the reference builds");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "eclipse-lab-"));
let state = 0x37b19;
function pick(items) {
  state = (Math.imul(1664525, state) + 1013904223) >>> 0;
  return items[(state >>> 8) % items.length];
}
const corpus = Array.from({ length: 36 }, () =>
  Array.from({ length: 3 }, () =>
    pick([
      "x = x + y",
      "x, y = y, x",
      "for j = lo,hi,step do x,y = x+y,y+j end",
      "t[k] = x; y = t[k]",
      "local function make(v) return function() return v end end; y = make(y)()",
      "local a,b=many(y); x,y=b,a",
      "x = x * y",
      "if x < y then x=y end",
    ]),
  ),
);
const driver = `
local function run(f)
  for _,v in ipairs({{2,5,1,4,1},{3,-1,4,-2,-2},{-3,0,2,1,1},{0,0,1,1,1}}) do
    local effects={}
    local t=setmetatable({}, {__newindex=function(t,k,v) effects[#effects+1]="w"..v end,
      __index=function(t,k) effects[#effects+1]="r";return 4 end})
    local function many(n) effects[#effects+1]="c";return n+1,n-1,nil end
    local function show(...) io.write(select("#",...),":");for i=1,select("#",...) do io.write(tostring((select(i,...))),"|") end end
    show(f(v[1],v[2],v[3],v[4],v[5],t,"field",many));print(table.concat(effects,","))
  end
end
`;
const source = (lines) =>
  "return function(x,y,lo,hi,step,t,k,many)\n" +
  lines.join("\n") +
  "\nreturn x,nil,y\nend";
const rows = [];
try {
  for (const dialect of [
    "lua-5.1.5",
    "lua-5.2.4",
    "lua-5.3.6",
    "lua-5.4.8",
    "LuaJIT-2.0",
    "LuaJIT-2.1",
  ]) {
    const src = path.resolve(root, dialect, "src"),
      jit = dialect.startsWith("LuaJIT"),
      exe = path.join(src, jit ? "luajit" : "lua");
    const env = {
      PATH: "/usr/bin:/bin",
      LANG: "C",
      LUA_PATH: path.join(src, "?.lua"),
    };
    const file = path.join(work, "program.lua"),
      out = path.join(work, "program.luac");
    const checked = (program, args, input) => {
      const p = spawnSync(program, args, {
        env,
        input,
        encoding: "utf8",
        timeout: 3000,
      });
      if (p.error || p.status !== 0) throw Error(p.error?.message ?? p.stderr);
      return p.stdout;
    };
    function compare(lines) {
      fs.writeFileSync(file, source(lines));
      checked(
        jit ? exe : path.join(src, "luac"),
        jit ? ["-bg", file, out] : ["-o", out, file],
      );
      const report = analyzeBytecode(fs.readFileSync(out));
      const rootFn = report.functions.find((f) => f.id === report.info.root);
      const model = rootFn.reconstruction;
      if (model.status !== "reconstructed") return { declined: model.reason };
      const expected = checked(
        exe,
        ["-"],
        driver + "run(assert(loadfile(" + JSON.stringify(out) + "))())",
      );
      const reconstructed = model.lines.map((l) => l.text).join("\n");
      const observed = checked(
        exe,
        ["-"],
        driver + "run((" + reconstructed + ")())",
      );
      return { expected, observed, reconstructed };
    }
    const counts = {
      dialect,
      programs: corpus.length,
      matched: 0,
      declined: 0,
      observations: 0,
      reasons: {},
    };
    for (const [index, program] of corpus.entries()) {
      const result = compare(program);
      if (result.declined) {
        counts.declined++;
        counts.reasons[result.declined] =
          (counts.reasons[result.declined] ?? 0) + 1;
        continue;
      }
      if (result.expected !== result.observed) {
        const id = createHash("sha256")
          .update(dialect + source(program))
          .digest("hex")
          .slice(0, 16);
        const dir = path.resolve("dist/eclipse-failures", id);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "original.lua"), source(program));
        fs.writeFileSync(path.join(dir, "original.luac"), fs.readFileSync(out));
        fs.writeFileSync(
          path.join(dir, "result.json"),
          JSON.stringify(
            { dialect, index, seed: "0x37b19", ...result },
            null,
            2,
          ),
        );
        let small = program;
        for (let n = small.length - 1; n >= 0; n--) {
          const candidate = small.filter((_, i) => i !== n),
            r = compare(candidate);
          if (!r.declined && r.expected !== r.observed) small = candidate;
        }
        fs.writeFileSync(path.join(dir, "minimized.lua"), source(small));
        throw Error("Semantic difference preserved at " + dir);
      }
      counts.matched++;
      counts.observations += 4;
    }
    rows.push(counts);
  }
  console.log(JSON.stringify(rows, null, 2));
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
