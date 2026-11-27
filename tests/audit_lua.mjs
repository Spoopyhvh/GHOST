import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

// The optional interpreter receives only these fixed, self-authored inputs.
const cli = resolve(process.env.GHOST_TEST_LUA ?? "dist/GhostLua");
const fixture = String.raw`local a = #"\x41"
local b = #"A\z  B"
if #"\x41" == 3 then b = b + 10 end
return a, b`;
const report = (text, dialect = "lua") => JSON.parse(execFileSync(cli, ["-", dialect], {
  input: text, encoding: "utf8", timeout: 3000,
})).lua;
const auto = report(fixture);
const failures = [];
const results = [];
for (const [dialect, source, expected] of [
  ["5.1", "lua-5.1.5", "3\t15"], ["5.2", "lua-5.2.4", "1\t2"],
  ["5.3", "lua-5.3.6", "1\t2"], ["5.4", "lua-5.4.8", "1\t2"],
  ["LuaJIT", "LuaJIT-2.0", "1\t2"], ["LuaJIT", "LuaJIT-2.1", "1\t2"],
]) {
  const explicit = report(fixture, dialect);
  if (process.env.GHOST_LUA_COMPILERS) {
    const executable = join(process.env.GHOST_LUA_COMPILERS, source, "src", dialect === "LuaJIT" ? "luajit" : "lua");
    for (const [mode, text] of Object.entries({ original: fixture, auto: auto.simplifiedSource, explicit: explicit.simplifiedSource })) {
      const observed = spawnSync(executable, ["-"], {
        input: "local function sample()\n" + text + "\nend\nprint(sample())", encoding: "utf8",
        env: { PATH: "/usr/bin:/bin", LANG: "C" }, timeout: 3000,
      });
      const actual = observed.stdout?.trim();
      results.push({ source, mode, actual, expected });
      if (observed.status !== 0 || actual !== expected) failures.push({ source, mode, actual, expected });
    }
  }
  assert(explicit.transformations.length > 0, dialect);
}
console.log(JSON.stringify({ runtimeChecks: results, failures }, null, 2));
assert.deepEqual(failures, []);
assert.equal(auto.info.status, "partial");
assert.match(auto.simplifiedSource, /\\x41/);
assert(auto.functions[0].cfg.edges.filter((edge) => ["true", "false"].includes(edge.kind)).every((edge) => edge.feasible === null));
assert.match(report('return #"\\065Z"').simplifiedSource, /^return\s+2\s*$/);
