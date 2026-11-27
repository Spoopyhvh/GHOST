// Execute only the owned fixture and its statically reconstructed forms.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const references = process.env.GHOST_LUA_COMPILERS;
if (!references) throw Error("Set GHOST_LUA_COMPILERS to the built Lua and LuaJIT reference trees");
const cli = resolve(process.env.GHOST_TEST_LUA || "dist/GhostLua");
const filename = resolve("fixtures/holdout/lua-values.lua");
const bytes = readFileSync(filename);
const hash = input => createHash("sha256").update(input).digest("hex");
const originalHash = hash(bytes);
function inspect(dialect) {
  const result = JSON.parse(execFileSync(cli, [filename, dialect], {
    timeout:5000, encoding:"utf8",
  })).lua;
  assert.equal(result.info.sha256, originalHash);
  assert.equal(result.originalSource, bytes.toString());
  assert.equal(result.info.status,"parsed",JSON.stringify(result.diagnostics));
  assert(result.transformations.length>0);
  for (const edit of result.transformations)
    assert.equal(edit.originalPreview, bytes.subarray(edit.start, edit.end).toString().slice(0,256));
  return result;
}

const auto = inspect("lua"), results = [], signedResults = [];
// These small programs each compile to their own independent constant pool.
const signedCases = [
  ["removed-zero", "if false then print(0) end; local x=-0.0; print(1/x == math.huge)", "true"],
  ["removed-negative-zero", "if false then print(-0.0) end; local x=0; print(1/x == math.huge)", "false"],
  ["skipped-operand", "local t=false and 0; local x=0 * -7; print(1/x == math.huge)", "true"],
  ["introduced-constant", "local z=0; local x=-({a=0}).a; print(1/x == math.huge)", "false"],
  ["table-field", "local t=({a=1,b=0}).a; local x=0*-7; print(1/x == math.huge)", "true"],
  ["negative-underflow","if false then print(0) end; local x=-1e-300*1e-300; print(1/x == math.huge)", "true"],
  ["negative-divisor", "if false then print(0) end; local x=0 / -1; print(1/x == math.huge)", "true"],
  ["negative-factor", "if false then print(0) end; local x=(1-2)*0; print(1/x == math.huge)", "true"],
];
const common = {
  metamethod:["11","17","joined","5","iact"],
  dynamic:["number","6","true","false"],
  logical:["false","true","0","true","true","CD"],
  tuple:["7","true","true","3","1","1","1","5"],
};
for (const [dialect, tree] of [
  ["5.1","lua-5.1.5"], ["5.2","lua-5.2.4"], ["5.3","lua-5.3.6"], ["5.4","lua-5.4.8"],
  ["LuaJIT","LuaJIT-2.0"], ["LuaJIT","LuaJIT-2.1"],
]) {
  const jit = dialect === "LuaJIT";
  const program = join(references, tree, "src", jit ? "luajit" : "lua");
  const explicit = inspect(dialect);
  const typed = dialect === "5.3" || dialect === "5.4";
  const expected = {...common,
    numbers:[typed ? "integer" : "number",typed ? "float" : "number","true","true"],
    zero:["true","true","true"],
  };
  for (const [mode, source] of [["original",bytes],["automatic",auto.simplifiedSource],["explicit",explicit.simplifiedSource]]) {
    const stdout = execFileSync(program, [...(jit ? ["-joff"] : []),"-"], {
      input:source, timeout:3000, encoding:"utf8", env:{ LANG:"C", PATH:"/usr/bin:/bin" },
    });
    const rows = stdout.trimEnd().split("\n").map(line=>line.split("\t"));
    assert.deepEqual(rows.map(([category]) => category).sort(), Object.keys(expected).sort());
    for (const [category, ...actual] of rows) {
      results.push({ tree, mode, category, actual, expected:expected[category] });
    }
  }
  for (const [id,input,puc51] of signedCases) {
    const run = (text) => execFileSync(program, [...(jit ? ["-joff"] : []),"-"], {
      input:text, timeout:3000, encoding:"utf8", env:{ LANG:"C", PATH:"/usr/bin:/bin" },
    }).trimEnd();
    const reference = run(input);
    if (dialect === "5.1") assert.equal(reference,puc51,id);
    for (const mode of ["lua",dialect]) {
      const result=JSON.parse(execFileSync(cli,["-",mode],{input,encoding:"utf8",timeout:3000})).lua;
      const actual=run(result.simplifiedSource);
      signedResults.push({tree,id,mode,reference,actual,sourcePreserved:result.simplifiedSource===input});
    }
  }
}
const failures = results.filter(row => JSON.stringify(row.actual)!==JSON.stringify(row.expected));
const signedFailures = signedResults.filter(row => row.actual !== row.reference);
const unsafeRewrite = signedResults.filter(row => (row.mode === "lua" || row.mode === "5.1") && !row.sourcePreserved);
assert.equal(hash(readFileSync(filename)),originalHash);
console.log(JSON.stringify({ originalHash, referenceRuntimes:6, valueExecutions:18, valueObservations:results.length,
  automaticTransformations:auto.transformations.length, valueFailures:failures.length,
  signedReferenceExecutions:signedCases.length*6, signedReconstructionExecutions:signedResults.length,
  signedSemanticFailures:signedFailures.length, unguardedRewrites:unsafeRewrite.length,
  results, signedResults },null,2));
assert.equal(failures.length,0);
assert.equal(signedFailures.length,0, "Signed-zero behavior changed on a reference runtime");
assert.equal(unsafeRewrite.length,0, "A Lua 5.1-compatible rewrite changed a signed-zero-sensitive chunk");
