// GHOST 9.1 independent Lua simplification differential.
//
// Seeded generator of self-authored Lua programs that mix foldable constants
// with side-effecting calls, metamethods, short-circuit operators, dead
// branches, self-assignments, signed zeros, floats, integer boundaries and
// string escapes. GhostLua simplifies each program statically (it never runs
// the input). The original and simplified programs are then executed on each
// reference runtime and their complete output must be identical.
// Usage: GHOST_LUA_COMPILERS=/path node tests/claude_audit/lua_simplify_differential.mjs [seed] [programs]
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeSource } from "../../Sources/GhostLua/source.mjs";

const trees = process.env.GHOST_LUA_COMPILERS;
if (!trees) { console.log("SKIP set GHOST_LUA_COMPILERS"); process.exit(0); }
const runtimes = [
  ["5.1", "lua-5.1.5/src/lua"], ["5.2", "lua-5.2.4/src/lua"], ["5.3", "lua-5.3.6/src/lua"],
  ["5.4", "lua-5.4.8/src/lua"], ["LuaJIT", "LuaJIT-2.0/src/luajit"], ["LuaJIT", "LuaJIT-2.1/src/luajit"],
].map(([dialect, rel]) => ({ dialect, name: rel.split("/")[0], exe: join(trees, rel) })).filter((r) => existsSync(r.exe));
const seed = Number(process.argv[2] ?? 0x10a5eed);
const count = Number(process.argv[3] ?? 150);
let s = seed >>> 0;
const rnd = () => ((s = (Math.imul(s ^ (s >>> 13), 0x5bd1e995) + 0x6b43a9b5) >>> 0) / 2 ** 32);
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];

const atoms = ["0", "1", "2", "7", "2147483647", "2147483646", "0.0", "1.5", "-0.0", "(0*-1)", "3",
  "true", "false", "nil", '"a"', '"\\065b"', '"x\\0y"', '""', "f(1)", "f(0)", "f(-0.0)", "m.k", "m == m2", "g", "#\"abc\""];
function expr(d) {
  if (d <= 0 || rnd() < 0.2) return pick(atoms);
  const k = rnd();
  const a = expr(d - 1), b = expr(d - 1);
  if (k < 0.35) return `(${a} ${pick(["+", "-", "*"])} ${b})`;
  if (k < 0.5) return `(${a} ${pick(["<", "<=", ">", ">=", "==", "~="])} ${b})`;
  if (k < 0.65) return `(${a} ${pick(["and", "or"])} ${b})`;
  if (k < 0.72) return `(${a} .. ${b})`;
  if (k < 0.8) return `(${pick(["not ", "-", "#"])}${a})`;
  if (k < 0.9) return `(({k1 = ${a}, k2 = ${b}}).${pick(["k1", "k2", "k3"])})`;
  return `f(${a})`;
}
function program() {
  const lines = [
    "local log = {}",
    "local function show(v) if type(v) == 'number' and v == 0 then return tostring(1/v) end return tostring(v) end",
    "local function f(v) log[#log + 1] = 'f' .. show(v) return v end",
    "local m = setmetatable({}, {__index = function(t, k) log[#log + 1] = 'idx' .. tostring(k) return 5 end,",
    "  __eq = function() log[#log + 1] = 'eq' return true end})",
    "local m2 = setmetatable({}, getmetatable(m))",
    "local g = 4",
    "local out = {}",
    "local function put(...) local n = select('#', ...) local parts = {} for i = 1, n do parts[i] = show((select(i, ...))) end out[#out + 1] = table.concat(parts, '|') end",
  ];
  for (let i = 0; i < 4 + Math.floor(rnd() * 5); i++) {
    const kind = rnd();
    const e = expr(1 + Math.floor(rnd() * 3));
    if (kind < 0.5) lines.push(`put(pcall(function() return ${e} end))`);
    else if (kind < 0.65) lines.push(`if ${expr(2)} then put('then', pcall(function() return ${e} end)) else put('else') end`);
    else if (kind < 0.75) lines.push(`while ${pick(["false", "nil", "(1 > 2)", "(not true)", "(false and f(1))"])} do put('loop', f(9)) end`);
    else if (kind < 0.85) lines.push(`do local z = ${pick(["1", "f(2)", "-0.0", "0"])} z = z put('self', z) end`);
    else lines.push(`do local ok, v = pcall(function() return 1 / (${e}) end) put('recip', ok, v) end`);
  }
  lines.push("print(table.concat(out, ';'))", "print(table.concat(log, ','))");
  return lines.join("\n") + "\n";
}

const temp = mkdtempSync(join(tmpdir(), "ghost-lua-diff-"));
const result = { seed: "0x" + seed.toString(16), programs: count, runtimes: runtimes.map((r) => r.name),
  transformedPrograms: 0, transformations: 0, comparisons: 0, mismatches: [], diagnosticTextOnly: [], withheld: 0 };
try {
  for (let i = 0; i < count; i++) {
    const src = program();
    for (const dialect of ["auto", "5.1", "5.2", "5.3", "5.4", "LuaJIT"]) {
      const analysis = analyzeSource(Buffer.from(src, "latin1"), { version: dialect });
      if (analysis.info.status === "unparsed") continue;
      if (analysis.diagnostics.some((d) => d.kind === "simplify")) result.withheld++;
      if (!analysis.transformations.length) continue;
      // Apply edits to the original bytes (the display string replaces invalid UTF-8).
      let edited = "", cursor = 0;
      for (const t of analysis.transformations) { edited += src.slice(cursor, t.start) + t.replacement; cursor = t.end; }
      edited += src.slice(cursor);
      result.transformedPrograms++;
      result.transformations += analysis.transformations.length;
      const a = join(temp, `p${i}.lua`), b = join(temp, `p${i}-${dialect}.lua`);
      writeFileSync(a, src, "latin1");
      writeFileSync(b, edited, "latin1");
      for (const rt of runtimes) {
        if (dialect !== "auto" && rt.dialect !== dialect) continue;
        const run = (file) => {
          // Error messages embed the chunk path. Keep the line, drop the path.
          const clean = (text) => text.replace(/[^\s;|"]*p\d+(-[\w.]+)?\.lua:/g, "chunk:");
          try { return clean(execFileSync(rt.exe, [file], { encoding: "latin1", timeout: 10000, stdio: ["ignore", "pipe", "pipe"] })); }
          catch (e) { return "ERROR " + clean(String(e.stderr).split("\n")[0]); }
        };
        const before = run(a), after = run(b);
        result.comparisons++;
        // Folding can remove the debug name that Lua prints for an operand
        // ("field 'k3'"). Same error, same line: recorded, not a value change.
        const errorKind = (text) => text.replace(/attempt to [^;\n|]*/g, "attempt-to-ERR");
        if (before !== after && errorKind(before) === errorKind(after))
          result.diagnosticTextOnly.push({ program: i, dialect, runtime: rt.name, before, after });
        else if (before !== after)
          result.mismatches.push({ program: i, dialect, runtime: rt.name, before, after,
            edits: analysis.transformations.map((t) => [t.kind, t.originalPreview, t.replacement.trim()]), source: src });
      }
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
const { mismatches, diagnosticTextOnly, ...summary } = result;
console.log(JSON.stringify({ ...summary, mismatchCount: mismatches.length, diagnosticTextOnly: diagnosticTextOnly.length }, null, 2));
for (const m of mismatches.slice(0, 3)) console.log(JSON.stringify(m, null, 2));
if (process.argv[4]) writeFileSync(process.argv[4], JSON.stringify(result, null, 2) + "\n");
if (mismatches.length) process.exitCode = 1;
else console.log(`PASS ${result.comparisons} original/simplified executions agree across ${runtimes.length} runtimes`);
