import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { observed, select } from "../fixtures/audit_bindings.mjs";

const cli = resolve(process.env.GHOST_AUDIT_ROOT || ".", "dist/GhostCLI");
const directory = mkdtempSync(join(tmpdir(), "ghost-language-integrity-"));
const report = (path, mode) => JSON.parse(execFileSync(cli, [path,mode])).language;
const checks = [];
function check(name, run) {
  try { run(); checks.push({name,pass:true}); }
  catch (error) { checks.push({name,pass:false,error:error.message}); }
}

try {
  const source = resolve("fixtures/audit_bindings.mjs");
  const js = report(source,"javascript");
  const binding = (ref) => js.bindings.find(row=>row.id===ref.binding);
  check("switch selector and case local bind in their evaluated environments", () => {
    assert.equal(select(),2);
    const uses = js.references.filter(r=>r.name==="choice");
    assert.deepEqual(uses.map(r=>binding(r)?.kind),["const","let"]);
  });
  check("static-block var cannot escape its block", () => {
    assert.deepEqual(observed.slice(0,2),[4,3]);
    const uses = js.references.filter(r=>r.name==="value");
    assert.deepEqual(uses.map(r=>binding(r)?.kind),["var","const"]);
  });
  check("class self-reference survives reassignment of the outer declaration", () => {
    assert.equal(observed[2],true);
    const uses = js.references.filter(r=>r.name==="Holder");
    assert.equal(uses.length,3);
    assert.notEqual(uses[0].binding,uses[1].binding);
    assert.equal(uses[1].binding,uses[2].binding);
    assert(binding(uses[0]));
  });

  const cSource=join(directory,"indices.c"), object=join(directory,"indices.o");
  writeFileSync(cSource,"int table[3]; int *where(void){return &table[2];} int seven(void){return 7;}\n");
  execFileSync("/usr/bin/clang",["--target=wasm32","-O2","-c",cSource,"-o",object]);
  const dump=execFileSync("/usr/bin/xcrun",["llvm-objdump","-dr",object],{encoding:"utf8"});
  assert.match(dump,/R_WASM_MEMORY_ADDR_SLEB\s+table\+8/);
  const bytes=readFileSync(object);
  const nameStart=bytes.indexOf(Buffer.from("reloc.CODE"));
  assert(nameStart>=0);
  function verifyObject(name,data) {
    const path=join(directory,name+".wasm");
    writeFileSync(path,data);
    const wasm=report(path,"wasm");
    const [where,seven]=wasm.functions;
    assert.equal(where.pseudocode.status,"unavailable");
    assert.equal(where.pseudocode.lines.length,0);
    assert(where.diagnostics.some(d=>/relocation/i.test(d.message)));
    assert.equal(where.instructions[0].operands[0],8);
    assert.match(where.instructions[0].targetStatus,/relocation/);
    assert.equal(seven.pseudocode.status,"straight-line");
    assert.match(seven.pseudocode.lines[0].text,/i32.const\(7\)/);
  }
  check("an LLVM address relocation is withheld while the adjacent function remains modeled",()=>verifyObject("stock",bytes));
  const renamed=Buffer.from(bytes);
  renamed.write("reloc.DATA",nameStart,"ascii");
  check("the encoded relocation target identifies the code section regardless of suffix",()=>verifyObject("renamed",renamed));
  check("a newer unsupported relocation layout withholds all affected semantic claims",()=>{
    // The two functions, code section index and single relocation count all fit in one ULEB byte.
    const changed=Buffer.from(bytes);
    const firstKind=nameStart+"reloc.CODE".length+2;
    assert.equal(changed[firstKind],4);
    changed[firstKind]=0x7f;
    const path=join(directory,"unknown-reloc.o"); writeFileSync(path,changed);
    const wasm=report(path,"wasm");
    assert.equal(wasm.info.status,"partial");
    assert(wasm.functions.every(f=>f.pseudocode.status==="unavailable"));
  });
  check("a truncated relocation crossing into the next instruction is rejected",()=>{
    const broken=Buffer.from(bytes);
    const offsetField=nameStart+"reloc.CODE".length+3;
    assert.equal(broken[offsetField],4);
    broken[offsetField]=5;
    const path=join(directory,"invalid-relocation.o");
    writeFileSync(path,broken);
    assert.throws(()=>execFileSync(cli,[path,"wasm"],{stdio:"pipe"}),error=>{
      assert.match(error.stdout.toString(),/relocation outside an instruction immediate/);
      return true;
    });
  });

  check("GhostCLI recovers a scalar choice compiled from C", () => {
    const source = join(directory, "choose.c");
    const object = join(directory, "choose.wasm");
    writeFileSync(source, "int choose(int flag, int a, int b) { return flag ? a : b; }\n");
    execFileSync("/usr/bin/clang", ["--target=wasm32", "-O2", "-c", source, "-o", object]);
    const [fn] = report(object, "wasm").functions;
    assert.equal(fn.pseudocode.status, "straight-line");
    const choice = fn.pseudocode.lines.find(line => line.operation === "select");
    assert.match(choice.text, / = \(v\d+ != 0\) \? v\d+ : v\d+$/);
    assert.equal(fn.pseudocode.lines.at(-1).text, "return " + choice.text.split(" ")[0]);
  });
  check("GhostCLI recovers optimized C guard returns and loop backedges", () => {
    const source = join(directory, "digits.c");
    const object = join(directory, "digits.o");
    writeFileSync(source, [
      '__attribute__((export_name("digits"))) unsigned digits(unsigned n) {',
      '  unsigned sum = 0;',
      '  while (n) { sum += n % 10; n /= 10; }',
      '  return sum;',
      '}',
      '__attribute__((export_name("guarded"))) int guarded(int n, int d) {',
      '  if (!d) return 42;',
      '  return n / d;',
      '}',
    ].join("\n"));
    execFileSync("/usr/bin/clang", ["--target=wasm32", "-O2", "-c", source, "-o", object]);
    const functions = report(object, "wasm").functions;
    const text = name => {
      const fn = functions.find(row => row.name === name);
      assert.equal(fn.pseudocode.status, "structured");
      return fn.pseudocode.lines.map(line => line.text).join("\n");
    };
    const loop = text("digits");
    assert.match(loop, /(L\d+): while \(true\) \{[\s\S]*continue \1\b/);
    assert.match(loop, /i32\.div_u/);
    const guard = text("guarded");
    assert.match(guard, /return v\d+[\s\S]*i32\.div_s[\s\S]*return v\d+/);
  });
  check("GhostCLI reconstructs every arm of an optimized C switch", () => {
    const source = join(directory, "dispatch.c");
    const object = join(directory, "dispatch.o");
    writeFileSync(source, [
      '__attribute__((export_name("choose"))) unsigned choose(unsigned k, unsigned n) {',
      '  switch (k) {',
      '    case 0: return n * 3;',
      '    case 1: return n >> 3;',
      '    case 2: return n ^ 17;',
      '    case 3: return n - 9;',
      '    case 4: return n / 7;',
      '    case 5: return n & 15;',
      '    default: return n + 11;',
      '  }',
      '}',
    ].join("\n"));
    execFileSync("/usr/bin/clang", ["--target=wasm32", "-O2", "-c", source, "-o", object]);
    const fn = report(object, "wasm").functions.find(row => row.name === "choose");
    const dispatch = fn.instructions.find(row => row.mnemonic === "br_table");
    assert(dispatch, "expected clang to emit a branch table");
    assert.equal(fn.pseudocode.status, "structured");
    const selection = fn.pseudocode.lines.filter(row => row.offset === dispatch.offset);
    const cases = selection.flatMap(row => [...row.text.matchAll(/\bcase (\d+):/g)].map(match => Number(match[1])));
    assert.deepEqual(cases.sort((a, b) => a - b), [0, 1, 2, 3, 4, 5]);
    assert(selection.some(row => row.text.trim() === "default:"));
  });
  // Authored, import-free Wasm bytecode for a function returning i32.
  const build = terminal => Buffer.from([
    0,97,115,109,1,0,0,0, 1,5,1,0x60,0,1,0x7f, 3,2,1,0,
    7,5,1,1,102,0,0, 10,8+terminal.length,1,6+terminal.length,
    0,0x41,3,0x41,7,...terminal,0x0b,
  ]);
  check("explicit Wasm return takes the signature suffix of the operand stack",()=>{
    const data=build([0x0f]); assert(WebAssembly.validate(data));
    const module=new WebAssembly.Module(data);
    assert.equal(new WebAssembly.Instance(module).exports.f(),7);
    const path=join(directory,"return.wasm"); writeFileSync(path,data);
    const fn=report(path,"wasm").functions[0];
    assert.equal(fn.pseudocode.status,"straight-line");
    assert.equal(fn.pseudocode.lines.at(-1).text,"return v1");
  });
  check("implicit Wasm end with extra stack values stays unresolved",()=>{
    const data=build([]); assert.equal(WebAssembly.validate(data),false);
    const path=join(directory,"invalid-end.wasm"); writeFileSync(path,data);
    assert.equal(report(path,"wasm").functions[0].pseudocode.status,"unavailable");
  });
  console.log(JSON.stringify({checks, llvm:dump.trim()},null,2));
  if(checks.some(row=>!row.pass)) process.exitCode=1;
} finally { rmSync(directory,{recursive:true,force:true}); }
