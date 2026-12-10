"""Exercise Clang -O2 buffer idioms and the actual Swift compiler/disassembly service."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

cli = Path(os.environ.get("GHOST_TEST_CLI", "dist/GhostCLI")).resolve()
source = """
typedef unsigned char byte;
unsigned checksum(const byte *p,unsigned n){unsigned sum=0;for(unsigned i=0;i<n;i++)sum+=p[i];return sum;}
void copy_bytes(byte *d,const byte *s,unsigned n){for(unsigned i=0;i<n;i++)d[i]=s[i];}
void fixed(volatile byte *d,const volatile byte *s){for(unsigned i=0;i<7;i++)d[i]=s[i];}
"""
with tempfile.TemporaryDirectory() as directory:
    d=Path(directory)
    native=d/"native.c"
    native.write_text(source)
    runner=d/"main.swift"
    runner.write_text("""
import Foundation
let args=CommandLine.arguments
let text=try String(contentsOfFile:args[1],encoding:.utf8)
let lines=text.components(separatedBy:"\\n")
let obj=try RecoveredCompiler.build(lines:lines,architecture:args[2],floating:false,decoder:URL(fileURLWithPath:args[3]))
if args[4]=="success" {
  precondition(obj.compiled && obj.instructions.count>1)
  precondition(Set(obj.instructions.compactMap { $0.sourceLine }).count>1)
} else {
  precondition(!obj.compiled && obj.diagnostics.contains { $0.line==2 && $0.message.contains("error:") })
}
""")
    check=d/"build-service"
    subprocess.run(["swiftc","-module-cache-path",str(d/"cache"),"Sources/GhostUI/RecoveredCompiler.swift",runner,"-o",check],check=True)
    for arch in ("arm64","x86_64"):
        obj=d/(arch+".o")
        subprocess.run(["clang","-arch",arch,"-O2","-c",native,"-o",obj],check=True)
        # Independent accumulators with a non-unit induction step.
        pair=d/"pair.c"
        pair.write_text("unsigned pairs(const unsigned char *p,unsigned n){unsigned a=0,b=0;for(unsigned i=0;i<n;i++){a+=p[2*i];b+=p[2*i+1];}return a+b;}")
        pair_obj=d/"pair.o"
        subprocess.run(["clang","-arch",arch,"-Os","-fno-vectorize","-fno-slp-vectorize","-fno-unroll-loops","-c",pair,"-o",pair_obj],check=True)
        f=json.loads(subprocess.check_output([cli,pair_obj]))["functions"][0]
        assert "reaching register definitions" in f["bufferPattern"]
        main=d/"pair_main.c"
        main.write_text("\n".join(row["text"] for row in f["bufferFunctionLines"])+
            "\nunsigned pairs(const unsigned char*,unsigned);\nint main(void){unsigned char p[1024];"
            "for(unsigned n=0;n<=512;n++){for(unsigned i=0;i<1024;i++)p[i]=(unsigned char)(n+31*i);"
            f"if(pairs(p,n)!=recovered_{int(f['address'],16)}(p,n))return 1;"+"}return 0;}")
        pair_exe=d/"pairs"
        subprocess.run(["clang","-arch",arch,main,pair_obj,"-o",pair_exe],check=True)
        subprocess.run([pair_exe],check=True)
        r=json.loads(subprocess.check_output([cli,obj]))
        functions={f["name"]:f for f in r["functions"]}
        recovered=[]
        for name in ("checksum","copy_bytes","fixed"):
            f=functions["_"+name]
            assert "bufferFunctionLines" in f,(arch,name,f["pseudocode"])
            recovered.append("\n".join(l["text"] for l in f["bufferFunctionLines"]))
            recovered.append("#define test_"+name+" recovered_"+str(int(f["address"],16)))
        h=d/"check.c"
        h.write_text("\n".join(recovered))
        subprocess.run([check,h,arch,cli,"success"],check=True)
        err=d/"error.c"
        err.write_text("unsigned example(void){\n return missing;\n}\n")
        subprocess.run([check,err,arch,cli,"error"],check=True)
        with h.open("a") as out:
            out.write("""
#include <string.h>
unsigned checksum(const unsigned char*,unsigned);
void copy_bytes(unsigned char*,const unsigned char*,unsigned);
void fixed(volatile unsigned char*,const volatile unsigned char*);
int main(void){
  unsigned char a[640],b[640];
  for(unsigned n=0;n<=257;n++){
    for(unsigned j=0;j<640;j++)a[j]=b[j]=(unsigned char)(j*133+n);
    if(test_checksum(a,n)!=checksum(b,n))return 1;
    for(int delta=-65;delta<=65;delta++){
      for(unsigned j=0;j<640;j++)a[j]=b[j]=(unsigned char)(j*133+n+delta);
      copy_bytes(a+80+delta,a+80,n);test_copy_bytes(b+80+delta,b+80,n);
      if(memcmp(a,b,sizeof a))return 2;
      fixed(a+80+delta,a+80);test_fixed(b+80+delta,b+80);
      if(memcmp(a,b,sizeof a))return 3;
    }
  }
}
""")
        exe=d/arch
        subprocess.run(["clang","-arch",arch,"-O2",h,obj,"-o",exe],check=True)
        subprocess.run([exe],check=True)
        # A changed guard must invalidate the whole-function idiom.
        changed=bytearray(obj.read_bytes())
        guard=next(i for i in r["instructions"] if i["flow"]=="conditional")
        at=int(guard["offset"],16)
        if arch=="arm64": changed[at+3]^=1
        else: changed[at+(changed[at]==0x0f)]^=1
        near=d/"near.o";near.write_bytes(changed)
        assert not next(f for f in json.loads(subprocess.check_output([cli,near]))["functions"] if f["name"]=="_checksum").get("bufferFunctionLines")
print("PASS optimized checksums, forward copies, unrolled copies, mutated guards, Clang object builds, disassembly, and compiler error line mapping on ARM64 and x86-64")
