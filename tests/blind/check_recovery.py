"""Exercise partial loops, returned call dependencies and behavioral counterexamples."""
import json
from pathlib import Path
import os
import tempfile
from benchmark import run, score, source_coverage

cli=Path(os.getenv("GHOST_TEST_CLI","dist/GhostCLI")).resolve()
with tempfile.TemporaryDirectory() as tmp:
    root=Path(tmp)
    for arch in ("arm64","x86_64"):
        assembly=("""
mov w19,#3
Lrepeat:
blr x20
subs w19,w19,#1
b.ne Lrepeat
add w0,w0,#1
ret
""" if arch=="arm64" else """
movl $3,%ebx
Lrepeat:
callq *%r12
decl %ebx
jne Lrepeat
addl $1,%eax
retq
""")
        killed="mov w0,#1\nret" if arch=="arm64" else "movl $1,%eax\nretq"
        call="blr x20" if arch=="arm64" else "callq *%r12"
        src=root/"loop.s"
        src.write_text(".text\n.globl _loop,_killed\n_loop:\n"+assembly+"\n_killed:\n"+call+"\n"+killed+"\n")
        obj=root/"loop.o"
        run("clang","-arch",arch,"-c",src,"-o",obj,check=True)
        funcs={f["name"]:f for f in json.loads(run(cli,obj,check=True).stdout)["functions"]}
        fn=funcs["_loop"]
        assert fn["firstBlocker"]["address"] in fn["blockers"]
        lines="\n".join(l["text"] for l in fn["pseudocode"])
        for term in ["do {","while (","effects unresolved","may depend on unresolved call"]:
            assert term in lines,(arch,term,lines)
        assert not any("may depend" in l["text"] for l in funcs["_killed"]["pseudocode"])

        build=root/"build";build.mkdir(exist_ok=True)
        (root/"xxhash.h").write_text("unsigned example(unsigned char *p,unsigned long long seed);")
        src=root/"oracle.c"
        src.write_text("unsigned example(unsigned char *p,unsigned long long seed){p[17]=4;return (unsigned)seed;}")
        obj=build/"oracle.o"
        run("clang","-arch",arch,"-c",src,"-o",obj,check=True)
        def check(body,index=None):
            fn={"semantic":{},"bufferFunctionLines":[{"text":"unsigned recovered_0(unsigned char*p,unsigned long long seed){"+body+"}"}]}
            return score(fn,"example",("unsigned",["buf","seed"]),arch,build,obj,".","xxhash",index)
        wrong="p[17]=seed?5:4;return (unsigned)seed+(seed!=0);"
        failure=check(wrong)
        assert failure["status"]=="wrong-result" and failure["case"]==1
        assert failure["firstDifferingByte"]=={"offset":17,"original":4,"rebuilt":5}
        assert failure["originalReturn"]+1==failure["rebuiltReturn"]
        assert len(bytes.fromhex(failure["inputs"]["buf"]))==80
        assert check(wrong,failure["case"])==failure
        assert check("p[17]=4;return (unsigned)seed;",failure["case"])=={"status":"validated"}
        memory_only=check("p[17]=5;return (unsigned)seed;")
        assert memory_only["originalReturn"]==memory_only["rebuiltReturn"]
        assert memory_only["firstDifferingByte"]=={"offset":17,"original":4,"rebuilt":5}
        (root/"xxhash.h").write_text("#include <stdint.h>\nunsigned statecase(uint64_t *p);")
        src.write_text('#include "xxhash.h"\nunsigned statecase(uint64_t *p){*p+=7;return 9;}')
        run("clang","-arch",arch,"-c",src,"-o",obj,check=True)
        model={"semantic":{},"bufferFunctionLines":[{"text":"unsigned recovered_0(uint64_t*p){*p+=8;return 9;}"}]}
        state=score(model,"statecase",("unsigned",["state"]),arch,build,obj,".","xxhash")
        assert state["originalReturn"]==state["rebuiltReturn"]==9 and state["stateMismatch"]=={"original":7,"rebuilt":8}
assert source_coverage([{"project":"p","name":"a","status":"validated"},{"project":"p","name":"a","status":"partial"}])=={
    "variants":2,"validatedVariants":1,"sourceFunctions":1,"validatedInAnyVariant":1,"validatedInEveryTestedVariant":0}
print("PASS partial loop, unresolved return, overwritten return and first mismatch replay on both architectures")
