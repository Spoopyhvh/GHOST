import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync, writeFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";

const root=mkdtempSync(join(tmpdir(),"ghost-pointer-"));
const project=resolve(process.env.GHOST_TEST_PROJECT ?? "dist/ghost-project");
const run=(file,...args)=>execFileSync(file,args,{encoding:"utf8",env:{...process.env,GHOST_STORE:join(root,"store")}});
try {
  for(const arch of ["arm64","x86_64"]){
    const arm=arch==="arm64";
    const wrapper=arm ? "stp x29,x30,[sp,#-16]!\nbl _identity\nbl _readfield\nldp x29,x30,[sp],#16\nret" :
      "pushq %rbp\ncallq _identity\nmovq %rax,%rdi\ncallq _readfield\npopq %rbp\nretq";
    const code=".text\n.globl _main, _first, _second, _identity, _readfield\n_main:\n"+
      (arm?"mov w0,#0\nret":"xorl %eax,%eax\nretq")+"\n_first:\n"+wrapper+"\n_second:\n"+wrapper+
      "\n_identity:\n"+(arm?"ret":"movq %rdi,%rax\nretq")+"\n_readfield:\n"+
      (arm?"ldr w0,[x0,#4]\nret":"movl 4(%rdi),%eax\nretq")+"\n";
    const src=join(root,"helpers.s"),exe=join(root,arch);
    writeFileSync(src,code);run("clang","-arch",arch,src,"-o",exe);
    const id=run(project,"save",exe).trim();
    const funcs=()=>JSON.parse(run(project,"inspect",id)).functions;
    const pick=name=>funcs().find(f=>f.name==="_"+name);
    const note=(address,kind,value)=>run(project,"note",id,address,kind,value);
    note(pick("first").address,"signature","int first(struct Item *p)");
    const field=pick("readfield").declarationOptions.find(o=>o.kind==="member:Item:4:4");
    assert(field,arch+" missing propagated member");
    note(field.address,field.kind,"int32_t length");
    const listing=()=>Object.values(pick("readfield").declarationLines).join("\n");
    assert.match(listing(),/->length.*declared parameter at .* via /);
    note(pick("second").address,"signature","int second(struct Other *p)");
    assert.match(listing(),/Ambiguous pointer type/);
  }
  console.log("PASS declared pointer through identity return and caller to field, provenance and conflicting callers on both architectures");
} finally {rmSync(root,{recursive:true,force:true});}
