"""Round-trip floating point leaves, then rename locals in independent saved projects."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

cli = Path(os.environ.get("GHOST_TEST_CLI", "dist/GhostCLI")).resolve()
project = Path(os.environ.get("GHOST_TEST_PROJECT", "dist/ghost-project")).resolve()
source = """
float gain(float x,float g){return x*g;}
double blend(double a,double b,double t){return a+(b-a)*t;}
int above(double a,double b){return a>b;}
float narrow(double x){return (float)x;}
double widen(float x){return x;}
unsigned checksum(const unsigned char *p, unsigned n){
  unsigned sum=0; for(unsigned i=0;i<n;i++)sum+=p[i]; return sum;
}
"""
harness = """
#include <math.h>
#include <string.h>
#include <stdint.h>
static int same(double a,double b){
  return (isnan(a)&&isnan(b)) || !memcmp(&a,&b,sizeof a);
}
float gain(float,float); double blend(double,double,double); int above(double,double);
float narrow(double); double widen(float);
RECOVERED
int main(void){
  double x[]={0.,-0.,1.,-2.5,0x1p-149,0x1p-1074,INFINITY,-INFINITY,NAN,
              1.0000000000000002,0x1.fffffffffffffp1023};
  for(unsigned i=0;i<sizeof x/sizeof *x;i++){
    double a=x[i];
    if(!same(narrow(a),recovered_narrow(a))||!same(widen(a),recovered_widen(a)))return 1;
    for(unsigned j=0;j<sizeof x/sizeof *x;j++){
      double b=x[j];
      if(!same(gain(a,b),recovered_gain(a,b))||above(a,b)!=recovered_above(a,b))return 2;
      for(unsigned k=0;k<sizeof x/sizeof *x;k++){
        double t=x[k];if(!same(blend(a,b,t),recovered_blend(a,b,t)))return 3;
      }
    }
  }
}
"""
with tempfile.TemporaryDirectory() as d:
    tmp = Path(d)
    env = dict(os.environ, GHOST_STORE=str(tmp/"store"))

    def run(*args):
        return subprocess.check_output(args, env=env, text=True).strip()

    c = tmp/"native.c"
    c.write_text(source)
    for arch in ("arm64", "x86_64"):
        obj = tmp/(arch+".o")
        run("clang","-arch",arch,"-O2","-fno-vectorize","-fno-slp-vectorize","-fno-unroll-loops","-c",c,"-o",obj)
        fns = json.loads(run(cli,obj))["functions"]
        recovered = []
        for name in ("gain","blend","above","narrow","widen"):
            fn = next(f for f in fns if f["name"]=="_"+name)
            body = "\n".join(row["text"] for row in fn["floatingPointLines"])
            recovered.append(re.sub(r"recovered_\d+", "recovered_"+name, body, count=1))
        h = tmp/"test.c"
        h.write_text(harness.replace("RECOVERED", "\n".join(recovered)))
        exe = tmp/arch
        run("clang","-arch",arch,"-O2","-ffp-contract=off",h,obj,"-o",exe)
        run(exe)
        pid = run(project,"save",obj)

        def inspect(name):
            return next(f for f in json.loads(run(project,"inspect",pid))["functions"] if f["name"]=="_"+name)

        def rename(name, suggested, new):
            fn = inspect(name)
            binding = next(v for v in fn["locals"] if v["suggested"]==suggested)
            run(project,"note",pid,fn["address"],binding["kind"],new)

        rename("checksum","accumulator","sum")
        lines = inspect("checksum")["localLines"]
        assert any("sum = sum +" in row["text"] for row in lines)
        assert all("sum" not in row["text"] for row in lines if not row["ir"].startswith("buffer."))
        rename("blend","value1","difference")
        blend = "\n".join(l["text"] for l in inspect("blend")["localLines"])
        assert blend.count("difference")==2 and "value1" not in blend
        assert "return difference" not in blend and "difference" not in str(inspect("gain"))
        run(project,"undo",pid)
        assert "difference" not in str(inspect("blend")["localLines"])
        run(project,"redo",pid)
        assert "difference" in str(inspect("blend")["localLines"])
        # Produce two distinct values in the same physical register, keep the
        # first live through a consumer, then replace the entire register.
        asm = tmp/"reuse.s"
        instructions = (
            ["fadd d3,d0,d1", "fmul d0,d3,d2", "fsub d3,d1,d2", "fadd d0,d0,d3"]
            if arch == "arm64" else
            [".intel_syntax noprefix", "addsd xmm0,xmm1", "mulsd xmm2,xmm0",
             "subsd xmm0,xmm1", "addsd xmm0,xmm2"]
        )
        asm.write_text(".text\n.globl _reuse\n_reuse:\n"+"\n".join(instructions)+"\nret\n")
        run("clang","-arch",arch,"-c",asm,"-o",obj)
        pid = run(project,"save",obj)
        rename("reuse","value1","firstValue")
        rows = [r["text"] for r in inspect("reuse")["localLines"]]
        assert "firstValue" in rows[1] and "firstValue" in rows[2]
        assert "firstValue" not in rows[4] and "firstValue" not in rows[5]
        arithmetic = (["add w2,w0,w1", "sub w0,w2,w1"] if arch=="arm64" else
                      [".intel_syntax noprefix","mov eax,edi","add eax,esi","sub eax,edi"])
        asm.write_text(".text\n.globl _integer\n_integer:\n"+"\n".join(arithmetic)+"\nret\n")
        run("clang","-arch",arch,"-c",asm,"-o",obj)
        pid = run(project,"save",obj)
        rename("integer","local1","intermediate")
        rows = [r["text"] for r in inspect("integer")["localLines"]]
        assert sum("intermediate" in r for r in rows) == 2, rows
print("PASS ARM64/x86-64 recompiled gain, blend, comparison, narrow and widen with signed zeros, NaNs, infinities and subnormals; persisted checksum and FP value names, undo/redo")
