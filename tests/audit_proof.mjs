import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compareExpressions, exploreDecisionTree } from "../Sources/GhostProof/proof.mjs";
import { compareNativeProjections } from "../Sources/GhostProof/native.mjs";
import { compareMemory } from "../Sources/GhostProof/memory.mjs";
import { registerProofTools } from "../server/proof.mjs";
import { z } from "zod";

const results = [];
async function check(name, run) {
  try {
    const detail = await run();
    results.push({ name, pass: true, ...(detail ? { detail } : {}) });
  } catch (error) {
    results.push({ name, pass: false, error: error.message });
  }
}

await check("scalar proof retains the assumptions actually submitted", async () => {
  const assume = [["eq", "x", "0x0"]];
  const report = await compareExpressions({ width: 8, inputs: ["x"], assume, left: "x", right: "0x0" });
  assert.equal(report.status, "proven-equivalent");
  assume[0][2] = "0xff";
  assert.deepEqual(report.assumptions, [["eq", "x", "0x0"]]);
});

await check("exploration preserves its tested predicates and return expressions", async () => {
  const predicate = ["slt", "x", "0x0"], expression = ["add", "x", "0x1"];
  const tree = await exploreDecisionTree({ width: 8, inputs: ["x"],
    program: ["branch", predicate, ["return", expression], ["return", "x"]] });
  predicate[0] = "ult";
  expression[0] = "sub";
  const path = tree.paths.find((p) => p.conditions[0].taken);
  assert.deepEqual(path.conditions[0].predicate, ["slt", "x", "0x0"]);
  assert.deepEqual(path.resultExpression, ["add", "x", "0x1"]);
});

await check("an empty decision-tree domain is reported as inconclusive", async () => {
  const tree = await exploreDecisionTree({ width: 8, inputs: ["x"],
    assume: [["eq", "x", "0x0"], ["ne", "x", "0x0"]], program: ["return", "x"] });
  assert.equal(tree.status, "inconclusive");
  assert.equal(tree.queries, 1);
  assert.deepEqual(tree.paths, []);
  assert.match(tree.scope, /no inputs/i);
});

await check("the CLI rejects an unrecognized assumption field", () => {
  const folder = mkdtempSync(join(tmpdir(), "ghost-proof-integrity-"));
  try {
    const spec = join(folder, "input.json");
    writeFileSync(spec, JSON.stringify({ width: 8, inputs: ["x"], assumptions: [["eq", "x", "0x0"]], left: "x", right: "0x0" }));
    const result = spawnSync(resolve("dist/GhostProof"), ["compare", spec], { encoding: "utf8", timeout: 10000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /unsupported field/i);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

await check("unsigned wrap and signed 8-bit shifts match exhaustive truth tables", async () => {
  const cases = [
    { left: ["ite", ["slt", "x", "0x0"], ["ashr", "x", "0x3"], ["lshr", "x", "0x3"]], right: ["ashr", "x", "0x3"],
      oracle: (x) => { const signed = (x << 24) >> 24; return [(signed < 0 ? signed >> 3 : x >>> 3) & 255, (signed >> 3) & 255]; } },
    { left: ["ite", ["ult", ["add", "x", "0x1"], "x"], "0xff", "0x0"], right: "0x0",
      oracle: (x) => [((x + 1) & 255) < x ? 255 : 0, 0] },
  ];
  for (const {left, right, oracle} of cases) {
    const differing = new Set(Array.from({length:256}, (_, x) => x).filter((x) => { const [a,b] = oracle(x); return a !== b; }));
    const proof = await compareExpressions({width: 8, inputs:["x"], left, right});
    assert.equal(proof.status, differing.size ? "proven-different" : "proven-equivalent");
    if (differing.size) {
      const witness = proof.counterexample;
      const x = Number(witness.inputs.x);
      assert(differing.has(x));
      assert.deepEqual([Number(witness.left),Number(witness.right)],oracle(x));
    }
  }
  return { assignments: cases.length * 256 };
});

await check("finite-array replay handles masked indices and conditional values", async () => {
  const i = ["and","i","0x1"], flipped = ["xor",i,"0x1"];
  const set = ["store","a",i,"v"];
  const result = await compareMemory({ width:8, inputs:["i","v"], arrays:{a:2},
    left:{value:["load",set,flipped]}, right:{value:["ite",["eq","v","0xff"],"0x0",["load","a",flipped]]} });
  assert.equal(result.status, "proven-different");
  const {inputs,arrays,left,right} = result.counterexample;
  const index = Number(inputs.i) % 2, source = arrays.a.map(Number), v = Number(inputs.v);
  const changed = [...source]; changed[index] = v;
  assert.equal(Number(left.value), changed[1-index]);
  assert.equal(Number(right.value), v === 255 ? 0 : source[1-index]);
  assert.notEqual(left.value,right.value);
});

await check("a difficult satisfiability query never produces a false proof from unknown", async () => {
  const factorA = 4294967291n, factorB = 4294967279n;
  const product = "0x" + (factorA * factorB).toString(16);
  const assume = [["eq",["mul","x","y"],product],["ult","0x1","x"],["ule","x","0xffffffff"],["ult","0x1","y"],["ule","y","0xffffffff"]];
  const report = await compareExpressions({ width:64,inputs:["x","y"],assume,left:"x",right:"x" });
  if (report.status === "inconclusive") assert.match(report.diagnostics.join(" "), /unknown/);
  else assert.equal(report.status, "proven-equivalent"); // A future solver can validly settle this identity.
  return { actualStatus:report.status, diagnostics:report.diagnostics };
});

await check("inconsistent saved SSA cannot certify a false native equivalence", async () => {
  const folder = mkdtempSync(join(tmpdir(), "ghost-proof-register-"));
  try {
    const asm = join(folder, "owned.S"), object = join(folder, "owned.o");
    writeFileSync(asm, ".text\n.globl _narrow\n_narrow:\nmov w0,w0\nadd x0,x0,#1\nret\n.globl _wide\n_wide:\nadd x0,x0,#1\nret\n");
    execFileSync("/usr/bin/clang", ["-arch","arm64","-c",asm,"-o",object]);
    const driver = join(folder, "oracle.c"), oracle = join(folder, "oracle");
    writeFileSync(driver, "#include <stdio.h>\nextern unsigned long long narrow(unsigned long long), wide(unsigned long long);\nint main(void){printf(\"%llu %llu\\n\", narrow(1ull<<32), wide(1ull<<32));}\n");
    execFileSync("/usr/bin/clang", ["-arch","arm64",driver,object,"-o",oracle]);
    assert.equal(execFileSync(oracle,[],{encoding:"utf8"}).trim(),"1 4294967297");
    const {functions} = JSON.parse(execFileSync(resolve("dist/GhostCLI"),[object]));
    const narrow=functions.find(f=>f.name==="_narrow"), wide=functions.find(f=>f.name==="_wide");
    const compare=(a,b)=>compareNativeProjections(a,b,["x0"],["x0"]);
    assert.equal((await compare(narrow,wide)).status,"proven-different");
    for (const damage of ["missing-width","redirected-return","altered-constant"]) {
      const corrupt=structuredClone(narrow), ir=corrupt.semantic;
      if (damage==="missing-width") delete ir.ssa.find(row=>row.op==="copy").operationBits;
      else if (damage==="redirected-return") ir.references.find(row=>row.user==="return").definition="in_x0";
      else ir.ssa.find(row=>row.op==="add").operands[1]="#2";
      const result=await compare(corrupt,wide);
      assert.equal(result.status,"unsupported",damage+" produced "+result.status);
    }
    return {machineOracle:["1","4294967297"], malformedSnapshots:3};
  } finally { rmSync(folder, {recursive:true,force:true}); }
});

await check("stored native proof rejects an outdated lift on either side", async () => {
  const folder = mkdtempSync(join(tmpdir(), "ghost-proof-lift-"));
  try {
    const asm = join(folder, "owned.S"), object = join(folder, "owned.o");
    writeFileSync(asm,".text\n.globl _inc\n_inc:\nadd x0,x0,#1\nret\n");
    execFileSync("/usr/bin/clang",["-arch","arm64","-c",asm,"-o",object]);
    const snapshot = JSON.parse(execFileSync(resolve("dist/GhostCLI"),[object]));
    const operations = new Map();
    let other;
    registerProofTools((name, desc, shape, run) => operations.set(name, run), {
      z, project:z.string(), address:z.string(), findFunction:r=>r.functions.find(f=>f.name==="_inc"), load:()=>other,
      verifyTrustedInput:(_,r)=>r.functions.find(f=>f.name==="_inc"),
    });
    const invoke = operations.get("proof_compare_functions");
    const args = {address:"0x0",other:"second",otherAddress:"0x0",leftCarriers:["x0"],rightCarriers:["x0"],assume:[]};
    // The semantic records remain valid. Only their producer identity changes.
    const legacy = { ...snapshot, info:{...snapshot.info,engineRevision:"8.0.0"} };
    const current = { ...snapshot, info:{...snapshot.info,engineRevision:snapshot.info.engineRevision} };
    other=current;
    assert.equal((await invoke(args,current)).status,"proven-equivalent");
    assert.equal((await invoke(args,legacy)).status,"unsupported");
    other=legacy;
    assert.equal((await invoke(args,current)).status,"unsupported");
  } finally { rmSync(folder, { recursive:true, force:true }); }
});

console.log(JSON.stringify({ tests:results.length, failures:results.filter((r)=>!r.pass).length, results }, null, 2));
if (results.some((row)=>!row.pass)) process.exitCode=1;
