"""Native vs rebuilt spill/reload with a direct helper, including alias counterexamples."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

def run(*argv):
    return subprocess.check_output(argv)

cli=Path(os.getenv("GHOST_TEST_CLI","dist/GhostCLI")).resolve()
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp)
    for arch in ("arm64","x86_64"):
        arm=arch=="arm64"
        start="sub sp,sp,#32\nstr x30,[sp,#16]" if arm else "pushq %rbp\nmovq %rsp,%rbp\nsubq $32,%rsp"
        store="str w1,[sp,#4]" if arm else "movl %esi,-4(%rbp)"
        reload="ldr w0,[sp,#4]" if arm else "movl -4(%rbp),%eax"
        end="ldr x30,[sp,#16]\nadd sp,sp,#32\nret" if arm else "addq $32,%rsp\npopq %rbp\nret"
        call="bl " if arm else "callq "
        pointer="add x0,sp,#4" if arm else "leaq -4(%rbp),%rdi"
        funcs={"saved": [store,call+"_pure",reload],
               "escaped":[store,pointer,call+"_writes",reload],
               "uncertain":[store,call+"_writes",reload],
               "uninitialized":[call+"_pure",reload]}
        parts=[".text"]
        for name,body in funcs.items():
            parts+=[".globl _"+name,"_"+name+":",start,*body,end]
        parts+=["_pure:", "add w0,w0,#7" if arm else "addl $7,%eax", "ret",
                "_writes:", "str wzr,[x0]" if arm else "movl $0,(%rdi)", "ret"]
        if arm:
            parts+=[".globl _address","_address:","adrp x0,_word@PAGE","add x0,x0,_word@PAGEOFF","ret",".data","_word:",".long 17"]
        asm=root/"helpers.s"; asm.write_text("\n".join(parts)+"\n")
        main=root/"main.c"; main.write_text("int main(void){return 0;}")
        exe=root/"sample"
        run("clang","-arch",arch,asm,main,"-o",exe)
        funcs={f["name"]:f for f in json.loads(run(cli,exe))["functions"]}
        if arm:
            target=int(next(line.split()[0] for line in run("nm",exe).decode().splitlines() if line.endswith(" _word")),16)
            assert any(l["ir"]=="address.page.offset" and str(target) in l["text"] for l in funcs["_address"]["pseudocode"])
        for name in ("escaped","uncertain","uninitialized"):
            assert not funcs["_"+name].get("stackFunctionLines"),(arch,name)
        saved=funcs["_saved"]
        assert saved.get("stackFunctionLines"),(arch,saved["pseudocode"])
        c="\n".join(row["text"] for row in saved["stackFunctionLines"])
        symbol="recovered_"+str(int(saved["address"],16))
        main.write_text(c+"\nunsigned saved(unsigned,unsigned),escaped(unsigned,unsigned);\nint main(void){unsigned x=0;"
            "for(unsigned i=0;i<4096;i++){x=x*1664525u+1013904223u;"
            f"if(saved(i,x)!={symbol}(i,x) || escaped(i,x)!=0)return 1;"+"}return 0;}")
        run("clang","-arch",arch,asm,main,"-O2","-o",exe)
        run(exe)
print("PASS 8192 native/rebuilt returns and six rejected uncertain functions")
