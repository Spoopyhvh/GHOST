// New decompiler semantics are independently gated by the scalar runtimes.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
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
  let refused = 0;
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
    for (const [i,[opcode]] of cases.entries()) {
      const f = report.functions.find((fn) => fn.name === "_fixture_" + i);
      assert.equal(f.semantic.status,"modeled");
      assert.equal(f.semantic.ir[0].op,opcode);
      const graph = flowGraph(f);
      const definition = f.semantic.ssa.find((row) => row.op === opcode);
      assert.equal(graph.nodes.get("value:"+definition.id).operation,opcode);
      assert.equal(graph.nodes.get("value:"+definition.id).constant,null);
      for (const runtime of ["GhostEMU","GhostSYM"]) {
        const values = Object.fromEntries(f.semantic.inputs.map((reg) =>
          [reg, runtime === "GhostEMU" ? "0x1234" : ["0x1234"]]));
        const run = spawnSync(join(resources,runtime),[obj,f.address,JSON.stringify(values)],
                              {encoding:"utf8",timeout:10000});
        assert.equal(run.status,1,run.stderr);
        assert.match(run.stderr,/outside the scalar runtime/);
        assert.equal(run.stdout.trim(),"");
        refused++;
      }
    }
  }
  console.log("PASS " + refused + " explicit GhostEMU/GhostSYM refusals, four supported control executions, original operation preserved in flow evidence");
} finally {
  rmSync(out, {recursive:true,force:true});
}
