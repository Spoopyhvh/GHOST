// New decompiler semantics are independently gated by the scalar runtimes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { compileScalar, ScalarMachine } from "../Sources/GhostExec/scalar.mjs";
import { flowGraph } from "../Sources/GhostIntelligence/flow.mjs";

const resources = resolve(process.env.GHOST_TEST_RESOURCES ?? "dist");
const out = mkdtempSync(join(tmpdir(), "ghost-titan-op-gate-"));
try {
  const arm = [];
  for (const [mnemonic, opcode] of [["add","add"],["sub","sub"],["and","and"],["orr","or"],["eor","xor"]]) {
    for (const shift of ["lsl","lsr"])
      arm.push([opcode + "." + shift, mnemonic + " x0, x0, x1, " + shift + " #3"]);
  }
  for (const mnemonic of ["add","sub"]) for (const ext of ["uxtw","sxtw"])
    arm.push([mnemonic + "." + ext, mnemonic + " x0, x0, w1, " + ext + " #4"]);
  arm.push(["extract.unsigned","ubfx x0,x0,#8,#8"],
           ["umaddl","umaddl x0,w0,w1,x0"], ["umsubl","umsubl x0,w0,w1,x0"]);
  arm.push(["xor.lsr","eor w0,w0,w1,lsr #31"],["add.lsl","add x0,x0,x1,lsl #63"],
           ["extract.unsigned","ubfx x0,x0,#60,#3"]);
  let verified = 0;
  const inputs = [0n,1n,0x123456789abcdef0n,0x80000000n,0xffffffffn,0x8000000000000000n,0xffffffffffffffffn];
  for (const [arch, cases] of [["arm64",arm],["x86_64",[["extract.unsigned","movzx eax,dil"]]]]) {
    const assembly = [arch === "x86_64" ? ".intel_syntax noprefix" : "", ".text",
      ".globl _control", "_control:", arch === "arm64" ? "mov x0,#7" : "mov eax,7", "ret"];
    for (const [i,[,instruction]] of cases.entries())
      assembly.push(".globl _fixture_" + i, "_fixture_" + i + ":", instruction, "ret");
    const src = join(out, arch + ".s"), obj = join(out, arch + ".o");
    writeFileSync(src, assembly.join("\n") + "\n");
    execFileSync("clang", ["-arch", arch, "-c", src, "-o", obj]);
    const report = JSON.parse(execFileSync(join(resources,"GhostCLI"),[obj]));
    const control = report.functions.find((fn) => fn.name === "_control");
    const emulated = JSON.parse(execFileSync(join(resources,"GhostEMU"),[obj,control.address,"{}"]));
    const explored = JSON.parse(execFileSync(join(resources,"GhostSYM"),[obj,control.address,"{}"]));
    assert.equal(emulated.result,"0x7");
    assert.equal(explored.paths[0].result,"0x7");
    const c = join(out,arch+".c"), native = join(out,arch);
    writeFileSync(c,["#include <stdio.h>","typedef unsigned long long U;",
      ...cases.map((_,i)=>`extern U fixture_${i}(U,U);`),
      "int main(void){U v[]={"+inputs.map(v=>v+"ULL").join(",")+"};",
      ...cases.map((_,i)=>`for(unsigned a=0;a<7;a++)for(unsigned b=0;b<7;b++)printf("%llx\\n",fixture_${i}(v[a],v[b]));`),
      "}"].join("\n"));
    execFileSync("clang",["-arch",arch,c,obj,"-o",native]);
    const expected=execFileSync(native,{encoding:"utf8"}).trim().split("\n").map(v=>BigInt("0x"+v));
    let index=0;
    for (const [i,[opcode]] of cases.entries()) {
      const f = report.functions.find((fn) => fn.name === "_fixture_" + i);
      assert.equal(f.semantic.status,"modeled");
      assert.equal(f.semantic.ir[0].op,opcode);
      const graph = flowGraph(f);
      const definition = f.semantic.ssa.find((row) => row.op === opcode);
      assert.equal(graph.nodes.get("value:"+definition.id).operation,opcode);
      assert.equal(graph.nodes.get("value:"+definition.id).constant,null);
      const program=compileScalar(report,f.address);
      for(const a of inputs) for(const b of inputs) {
        const values=Object.fromEntries(program.inputs.map(reg=>{
          const input=["w1","x1"].includes(reg)?b:a;
          return [reg,"0x"+BigInt.asUintN(program.width,input).toString(16)];
        }));
        const answer=expected[index++];
        assert.equal(BigInt(new ScalarMachine(program,values).run(8).result),answer,opcode);
        if(a===inputs[2] && b===inputs[4]) {
          const domains=Object.fromEntries(Object.entries(values).map(([k,v])=>[k,[v]]));
          for (const runtime of ["GhostEMU","GhostSYM"]) {
            const result=JSON.parse(execFileSync(join(resources,runtime),[obj,f.address,JSON.stringify(runtime==="GhostEMU"?values:domains)]));
            assert.equal(BigInt(runtime==="GhostEMU"?result.result:result.paths[0].result),answer,opcode);
          }
        }
        verified++;
      }
      if(opcode.endsWith(".lsl") || opcode==="extract.unsigned"){
        const invalid=structuredClone(report);
        invalid.functions.find(r=>r.address===f.address).semantic.ir[0].operands[2]="#99";
        assert.throws(()=>compileScalar(invalid,f.address),/Invalid/);
      }
    }
  }
  console.log("PASS "+verified+" comparisons against compiled CPU fixtures and GhostEMU/GhostSYM CLI checks");
} finally {
  rmSync(out, {recursive:true,force:true});
}
