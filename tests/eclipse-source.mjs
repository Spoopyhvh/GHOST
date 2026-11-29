import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { analyzeBytecode } from "../Sources/GhostLua/bytecode.mjs";

const trees = process.env.GHOST_LUA_COMPILERS;
assert(trees, "Set GHOST_LUA_COMPILERS to the six pinned compiler trees");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "eclipse-source-"));
const source = path.resolve("fixtures/holdout/eclipse.lua");
const corpus = path.join(trees, "lua-5.1.5/test");
const judges = [
  "eq(pack(f(nil,7,false)),pack(false,nil,7,false))",
  'eq(pack(f(2,3)),pack(8)); local log=""; local m=setmetatable({},{__mul=function(a,b) log=log.."m";return 6 end,__add=function(a,b) log=log.."a";return 10 end}); assert(f(m,m)==10 and log=="ma"); assert(not pcall(f,{},{}))',
  'local t={}; eq(pack(f(t,"x",7)),pack(7,t));assert(t.x==7);local log="";local mt=setmetatable({},{__newindex=function()log=log.."w" end,__index=function()log=log.."r";return 9 end});eq(pack(f(mt,0,false)),pack(9,mt));assert(log=="wr")',
  "eq(pack(f(3,nil,7,nil)),pack(3,nil,7,nil));eq(pack(f()),pack(nil))",
  "eq(pack(f(function(...)return ... end,7,nil,8,nil)),pack(7,nil,8,nil));eq(pack(f(function()end)),pack())",
  "eq(pack(f(function(x)return x,nil,false,4 end,7)),pack(false,7,nil));eq(pack(f(function() end)),pack(nil,nil,nil))",
  'eq(pack(f()),pack("A\\0009",true,nil))',
  "eq(pack(f(false,7)),pack(false));eq(pack(f(nil,7)),pack(nil));eq(pack(f(0,7)),pack(7))",
  "assert(f(0)==0 and f(1)==1 and f(5)==15 and f(-2)==0); assert(not pcall(f,{}))",
  "local a,b=f(3),f(false);eq(pack(a()),pack(3));eq(pack(b()),pack(false));eq(pack(a()),pack(3))",
];
const preamble =
  'local function pack(...) return {n=select("#",...),...} end\nlocal function eq(a,b) assert(a.n==b.n); for i=1,a.n do assert(a[i]==b[i]) end end\n';
const realWorld = [],
  holdout = [];
try {
  for (const dialect of [
    "lua-5.1.5",
    "lua-5.2.4",
    "lua-5.3.6",
    "lua-5.4.8",
    "LuaJIT-2.0",
    "LuaJIT-2.1",
  ]) {
    const bin = path.resolve(trees, dialect, "src"),
      jit = dialect.startsWith("LuaJIT");
    const env = {
      PATH: "/usr/bin:/bin",
      LANG: "C",
      LUA_PATH: path.join(bin, "?.lua"),
    };
    const runtime = path.join(bin, jit ? "luajit" : "lua");
    function compile(file, strip) {
      const out = path.join(temp, "out");
      execFileSync(
        jit ? runtime : path.join(bin, "luac"),
        jit
          ? [strip ? "-bs" : "-bg", file, out]
          : [...(strip ? ["-s"] : []), "-o", out, file],
        { env, timeout: 5000 },
      );
      return fs.readFileSync(out);
    }
    let debug;
    for (const strip of [false, true]) {
      const report = analyzeBytecode(compile(source, strip));
      if (!strip) debug = report;
      const declarations = [],
        checks = [];
      let supported = 0,
        rootChecked = false;
      for (const [idx, f] of report.functions.entries()) {
        const original = debug.functions[idx],
          n = original.range.startLine;
        const r = f.reconstruction;
        assert.deepEqual(
          f.instructions.map((i) => i.raw),
          original.instructions.map((i) => i.raw),
        );
        if (r.status !== "reconstructed") continue;
        if (f.id === report.info.root) {
          const expr = r.lines.map((l) => l.text).join("\n");
          declarations.push(
            "do local rebuilt={(" +
              expr +
              ")()} assert(#rebuilt==10)\n" +
              judges
                .map(
                  (j, i) => "do local f=rebuilt[" + (i + 1) + "] " + j + " end",
                )
                .join("\n") +
              " end",
          );
          rootChecked = true;
          continue;
        }
        assert(
          original.parent === debug.info.root && n >= 1 && judges[n - 1],
          JSON.stringify([dialect, f.id, n]),
        );
        if (n <= 7) supported++;
        const expression = r.lines.map((l) => l.text).join("\n");
        declarations.push(
          "do local f=" + expression + "\n" + judges[n - 1] + " end",
        );
        checks.push(n);
      }
      // Execute only our authored holdout and its derived forms.
      const originalChecks = checks
        .map((n) => "do local f=orig[" + n + "]\n" + judges[n - 1] + " end")
        .join("\n");
      execFileSync(runtime, ["-"], {
        input:
          preamble +
          "local orig={assert(loadfile(" +
          JSON.stringify(source) +
          "))()}\n" +
          originalChecks +
          "\n" +
          declarations.join("\n"),
        env,
        timeout: 5000,
      });
      holdout.push({
        dialect,
        strip,
        prototypes: report.functions.length,
        supported,
        subset: 7,
        rootChecked,
        checked: checks,
      });
      assert.equal(supported, 7, dialect);
      assert(
        new Set(checks).size === judges.length && rootChecked,
        dialect + " must recover the truth-test and whole owned fixture",
      );
    }
    if (jit) continue;
    const files = [];
    for (const file of fs
      .readdirSync(corpus)
      .filter((n) => n.endsWith(".lua"))
      .sort()) {
      try {
        const bytes = compile(path.join(corpus, file), false),
          start = performance.now();
        const report = analyzeBytecode(bytes);
        const analysisMs = performance.now()-start;
        const luac = path.join(bin,"luac");
        const listing = execFileSync(luac,["-l","-p",path.join(temp,"out")],{env,encoding:"latin1"});
        const referencePrototypes = [...listing.matchAll(/^(?:main|function) </gm)].length;
        assert.equal(report.functions.length,referencePrototypes,file+" prototype discovery");
        for (const f of report.functions.filter(fn=>fn.reconstruction.status==="reconstructed")) {
          execFileSync(luac,["-p","-"],{env,input:"return "+f.reconstruction.lines.map(l=>l.text).join("\n")});
        }
        const reasons = {};
        for (const f of report.functions)
          if (f.reconstruction.reason)
            reasons[f.reconstruction.reason] =
              (reasons[f.reconstruction.reason] ?? 0) + 1;
        files.push({
          file,
          bytes: bytes.length,
          ms: +analysisMs.toFixed(3),
          referencePrototypes,
          prototypes: report.functions.length,
          emitted: report.functions.filter(
            (f) => f.reconstruction.status === "reconstructed",
          ).length,
          reasons,
        });
      } catch (e) {
        files.push({ file, error: e.message.slice(0, 200) });
      }
    }
    realWorld.push({ dialect, files });
    assert(!files.some(f=>f.error),JSON.stringify(files.filter(f=>f.error)));
  }
  console.log(
    JSON.stringify(
      { holdout, realWorld, maxRssKiB: process.resourceUsage().maxRSS },
      null,
      2,
    ),
  );
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
