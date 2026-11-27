"""Compile and execute only the in-tree arithmetic fixtures and their bounded lifted counterparts."""
import json, os, pathlib, subprocess, tempfile
root=pathlib.Path(__file__).resolve().parents[1]
cli=pathlib.Path(os.environ.get("GHOST_TEST_CLI",root/"dist/GhostCLI"))
def run(*args,**kwargs):
    return subprocess.run(args,check=True,timeout=30,capture_output=True,**kwargs)
def report(path,*args):
    return json.loads(run(cli,path,*args).stdout)
with tempfile.TemporaryDirectory() as folder:
    d=pathlib.Path(folder)
    for arch in ["arm64","x86_64"]:
        obj=d/(arch+".o")
        run("clang","-arch",arch,"-c",root/"fixtures/joins.S","-o",obj)
        image=report(obj)
        funcs={f["name"]:f for f in image["functions"]}
        s=funcs["_choose"]["semantic"]
        assert s["status"]=="modeled",s
        assert s["style"]=="structured"
        assert any(v["op"]=="phi" and len(set(v["operands"]))==2 for v in s["ssa"])
        ins={i["address"] for i in image["instructions"]}
        for f in funcs.values():
            model=f["semantic"]
            assert all(row["address"] in ins for row in model["lines"])
            ids={row["id"] for row in model["ssa"]}
            assert len(ids)==len(model["ssa"])
            assert all(link["definition"] in ids for link in model["references"])
            assert all(v in ids or v.startswith("#") for row in model["ssa"] for v in row["operands"])
        if arch=="x86_64":continue
        assert all("nzcv" not in i["reads"] for i in image["instructions"] if i["mnemonic"]=="cbz")
        loop=funcs["_countsum"]["semantic"]
        assert len(loop["loops"])==1 and any(v["op"]=="phi" for v in loop["ssa"])
        assert loop["style"]=="structured"
        harness=['#include <stdint.h>','#include <stdio.h>']
        for name in ["choose","countsum","classify"]:
            model=funcs["_"+name]["semantic"]
            assert model["status"]=="modeled" and model["style"]=="structured",model
            args=', '.join("uint32_t in_"+x for x in model["inputs"])
            harness+=["extern uint32_t "+name+"(uint32_t,uint32_t);","static uint32_t lift_"+name+"("+args+") {"]
            harness += [line["text"] for line in model["lines"]]+["}"]
        harness+=['''int main(void){
            uint32_t samples[]={0,1,2,0x7fffffffU,0x80000000U,0xfffffffeU,0xffffffffU};
            for(int i=0;i<7;i++)for(int j=0;j<7;j++){
                uint32_t x=samples[i],y=samples[j];
                uint32_t expected=(x==0?7u:19u)+y;
                if(choose(x,y)!=expected||lift_choose(x,y)!=expected)return 1;
                uint32_t signx=x^0x80000000u,signy=y^0x80000000u;
                expected=signx<signy?(signx<0x80000000u?9:5):3;
                if(classify(x,y)!=expected||lift_classify(x,y)!=expected)return 2;
            }
            for(uint32_t x=0;x<128;x++)if(lift_countsum(x)!=x*(x+1)/2||countsum(x,0)!=lift_countsum(x))return 3;
            return 0;}''']
        c=d/"equivalence.c";c.write_text('\n'.join(harness))
        run("clang","-arch","arm64","-O2",c,obj,"-o",d/"check")
        run(d/"check")
    raw=d/"raw";raw.write_bytes(bytes.fromhex("1f2003d5")*5)
    assert len(report(raw,"arm64","0","2")["instructions"])==2
    assert subprocess.run([cli,raw,"arm64","0","65537"],capture_output=True).returncode!=0
    # ADD now contributes its own operands. The earlier CMP must not be reused.
    flags = d/"new_flags.S"
    obj = d/"new_flags.o"
    flags.write_text(".intel_syntax noprefix\n.text\n.globl _edge\n_edge:\ncmp edi, 0\nadd esi, 1\nje 1f\nmov eax, 1\n1: ret\n")
    run("clang","-arch","x86_64","-c",flags,"-o",obj)
    modeled=report(obj)["functions"][0]["semantic"]
    assert modeled["status"]=="modeled"
    assert next(op for op in modeled["ir"] if op["op"]=="branch")["predicateFlags"]=="add"
    # Reject stale flags, an overwritten ARM return address, and unbalanced frames.
    for arch,source in [
        ("arm64","mov w30, w0\nret"),
        ("arm64","sub sp, sp, #16\nldr w0, [sp, #4]\nadd sp, sp, #16\nret"),
        ("x86_64","push rbp\nmov rbp, rsp\nret"),
        ("x86_64","cmp edi, 0\nshl esi, 1\nje 1f\nmov eax, 1\n1: ret"),
        ("x86_64","push rbp\nmov rbp, rsp\nmov dword ptr [rbp], eax\npop rbp\nret")]:
        src=d/"reject.S";obj=d/"reject.o"
        prefix=".intel_syntax noprefix\n" if arch=="x86_64" else ""
        src.write_text(prefix+".text\n.globl _edge\n_edge:\n"+source+"\n")
        run("clang","-arch",arch,"-c",src,"-o",obj)
        model=report(obj)["functions"][0]["semantic"]
        assert model["status"]=="partial" and model["diagnostics"],model
    # Seeded byte mutations are decoded only. Every modeled use still needs a definition.
    import random
    rng=random.Random(7219)
    for arch,code in [("arm64","2000805200040011c0035fd6"),("x86_64","89f883c001c3")]:
        for i in range(40):
            buf=bytearray.fromhex(code)
            for _ in range(1+i%3):buf[rng.randrange(len(buf))]^=1<<rng.randrange(8)
            raw.write_bytes(buf);output=report(raw,arch)
            for fn in output["functions"]:
                model=fn["semantic"];ids={row["id"] for row in model.get("ssa",[])}
                assert all(x["definition"] in ids for x in model.get("references",[]))
print("Passed five conservative fallback regressions and 80 deterministic instruction mutations")
print("Passed ARM64/x86-64 joins, SSA links, loop recovery, bounded budgets and 226 native/source/reconstructed scalar comparisons")
