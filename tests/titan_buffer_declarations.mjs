import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";

const dir = mkdtempSync(join(tmpdir(), "ghost-buffer-types-"));
const env = {...process.env, GHOST_STORE: join(dir, "store")};
const cli = process.env.GHOST_TEST_CLI ?? resolve("dist/GhostCLI");
const admin = process.env.GHOST_TEST_PROJECT ?? resolve("dist/ghost-project");
const run = (file, args) => execFileSync(file, args, {env, encoding:"utf8"});
const source = join(dir, "native.c");
writeFileSync(source, `
typedef unsigned char byte;
unsigned checksum(const byte *p, unsigned n) {
  unsigned sum=0; for(unsigned i=0;i<n;i++) sum+=p[i]; return sum;
}
void copy_bytes(byte *dst,const byte *src,unsigned n) {
  for(unsigned i=0;i<n;i++) dst[i]=src[i];
}
__attribute__((noinline)) unsigned first_byte(volatile byte *p) {return *p;}
__attribute__((noinline)) unsigned use_byte(volatile byte *p) {return first_byte(p)+1;}
struct item { unsigned a,b; };
__attribute__((noinline)) unsigned read_fields(volatile struct item *p) {return p->a+p->b;}
__attribute__((noinline)) unsigned write_fields(volatile struct item *p) {p->b=3;return p->a;}
__attribute__((noinline)) unsigned caller(volatile struct item *p) {return 1+read_fields(p);}
`);
try {
  for (const arch of ["arm64","x86_64"]) {
    const obj = join(dir, arch+".o");
    for (const level of ["-O0","-O2"]) {
      run("clang", ["-arch",arch,level,"-c",source,"-o",obj]);
      const r = JSON.parse(run(cli,[obj]));
      const copy = r.functions.find(f=>f.name==="_copy_bytes");
      for (const op of ["buffer.load.u8","buffer.store.u8"])
        assert(copy.pseudocode.some(l=>l.ir===op), arch+level+op);
    }
    run("clang", ["-arch",arch,"-O2","-fno-unroll-loops","-fno-vectorize",
      "-fno-slp-vectorize","-c",source,"-o",obj]);
    const r = JSON.parse(run(cli,[obj]));
    const body = name => {
      const lines = r.functions.find(f=>f.name==="_"+name).pseudocode.filter(l=>l.ir.startsWith("buffer."));
      assert(lines[0].text.startsWith("do {") && lines.at(-1).ir==="buffer.loop.backedge");
      return lines.map(l=>l.text).join("\n");
    };
    // Initialize machine registers at loop entry from the known fixture ABI.
    // The decompiler supplies the entire loop body and the backedge predicate.
    const arm = arch==="arm64";
    const wrapper = join(dir, "check.c");
    writeFileSync(wrapper,`
#include <stdint.h>
#include <string.h>
unsigned checksum(const uint8_t *,unsigned);
void copy_bytes(uint8_t *,const uint8_t *,unsigned);
unsigned recovered_sum(const uint8_t *p,unsigned n) {
  if(!n)return 0;
  ${arm?"uintptr_t x8=(uintptr_t)p,x9=n; uint32_t w0=0,w10;":
    "uintptr_t rdi=(uintptr_t)p,rdx=0,rcx=n; uint32_t eax=0,esi;"}
  ${body("checksum")}
  return ${arm?"w0":"eax"};
}
void recovered_copy(uint8_t *d,const uint8_t *s,unsigned n) {
  if(!n)return;
  ${arm?"uintptr_t x0=(uintptr_t)d,x1=(uintptr_t)s,x8=n; uint32_t w9;":
    "uintptr_t rdi=(uintptr_t)d,rsi=(uintptr_t)s,rax=n,rcx=0; uint32_t edx;\n#define dl ((uint8_t)edx)"}
  ${body("copy_bytes")}
}
int main(void) {
  uint8_t a[260],b[260];
  for(unsigned n=0;n<=255;n++) for(unsigned shift=0;shift<3;shift++){
    for(unsigned i=0;i<260;i++) a[i]=b[i]=(uint8_t)(i*131+n);
    if(checksum(a,n)!=recovered_sum(b,n))return 1;
    copy_bytes(a+shift,a+1,n);recovered_copy(b+shift,b+1,n);
    if(memcmp(a,b,sizeof a))return 2;
  }
  return 0;
}`);
    const exe = join(dir,arch);
    run("clang",["-arch",arch,wrapper,obj,"-o",exe]); run(exe,[]);
    // Compile the complete emitted functions, including their own entry,
    // empty-input path, loop and return. No fixture register bindings.
    const full = name => {
      const fn = r.functions.find(f=>f.name==="_"+name);
      assert(fn.bufferFunctionLines,arch+" "+name);
      const c = fn.bufferFunctionLines.map(l=>l.text).join("\n");
      const symbol = c.match(/\brecovered_\d+/)[0];
      const alias = name === "checksum" ? "recovered_sum" : "recovered_copy";
      return c+"\n#define "+alias+" "+symbol+"\n";
    };
    const copyFn = r.functions.find(f=>f.name==="_copy_bytes");
    const guard = r.instructions.find(i=>BigInt(i.address)>=BigInt(copyFn.address) && i.flow==="conditional");
    const changed = readFileSync(obj);
    const at = Number(BigInt(guard.offset));
    if (arm) changed[at+3] ^= 1; // cbz to cbnz
    else changed[at+(changed[at]===0x0f ? 1 : 0)] ^= 1; // je to jne
    const variant=join(dir,"inverted.o");
    writeFileSync(variant,changed);
    assert(!JSON.parse(run(cli,[variant])).functions.find(f=>f.name==="_copy_bytes").bufferFunctionLines);
    const main = "\nint main(void)" + readFileSync(wrapper,"utf8").split("\nint main(void)")[1];
    writeFileSync(wrapper,"#include <stdint.h>\n#include <string.h>\nunsigned checksum(const uint8_t*,unsigned);\nvoid copy_bytes(uint8_t*,const uint8_t*,unsigned);\n"
      + full("checksum")+"\n"+full("copy_bytes")+main);
    run("clang",["-arch",arch,"-O2",wrapper,obj,"-o",exe]); run(exe,[]);
    const project = run(admin,["save",exe]).trim();
    const inspect = () => JSON.parse(run(admin,["inspect",project])).functions;
    const pick = name => inspect().find(f=>f.name==="_"+name);
    const note = (o,value) => run(admin,["note",project,o.address,o.kind,value]);
    assert(Object.values(pick("use_byte").declarationLines).some(t=>t.includes("inferred byte-buffer argument")));
    const fn = pick("read_fields");
    note({address:fn.address,kind:"signature"},"uint32_t read_fields(struct item *p)");
    assert(Object.values(pick("caller").declarationLines).some(t=>t.includes("(struct item *)"+(arm?"x0":"rdi"))));
    {
      for(const name of ["read_fields","write_fields"]) {
        const binding=pick(name).declarationOptions.find(o=>o.kind.startsWith("layout:"));
        assert(binding); note(binding,"Item");
      }
      const field=pick("read_fields").declarationOptions.find(o=>o.kind==="member:Item:4:4");
      assert(field);note(field,"int32_t length");
      for(const name of ["read_fields","write_fields"])
        assert(Object.values(pick(name).declarationLines).some(t=>t.includes("->length")));
      run(admin,["undo",project]);
      assert(!Object.values(pick("read_fields").declarationLines).some(t=>t.includes("->length")));
      run(admin,["redo",project]);
      assert(Object.values(pick("write_fields").declarationLines).some(t=>t.includes("->length")));
    }
  }
  console.log("PASS byte accesses at O0/O2, 1,536 native/recompiled scalar loop comparisons for each operation, shared typed fields, undo/redo and typed direct calls on both architectures.");
} finally {rmSync(dir,{recursive:true,force:true});}
