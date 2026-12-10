import json
import os
from pathlib import Path
import subprocess
import tempfile

cli = Path(os.environ.get("GHOST_TEST_CLI", "dist/GhostCLI")).resolve()
admin = Path(os.environ.get("GHOST_TEST_PROJECT", "dist/ghost-project")).resolve()

with tempfile.TemporaryDirectory() as directory:
    d = Path(directory)
    env = dict(os.environ, GHOST_STORE=str(d/"store"))
    def run(*args):
        return subprocess.check_output(args, text=True, env=env).strip()

    for arch in ("arm64","x86_64"):
        src, exe, stripped = d/"case.s", d/"case", d/"stripped"
        body = ("stp x29,x30,[sp,#-16]!\nmov x29,sp\nmov w0,#2\nldp x29,x30,[sp],#16\nret"
                if arch=="arm64" else "pushq %rbp\nmovq %rsp,%rbp\nmovl $2,%eax\npopq %rbp\nret")
        src.write_text(".text\n.globl _main\n_main:\n"+body+"\n_private_one:\n"+body+"\n_private_two:\n"+body+"\n")
        run("clang","-arch",arch,"-Wl,-no_function_starts",src,"-o",exe)
        ref=json.loads(run(cli,exe))
        run("strip","-x","-o",stripped,exe)
        r=json.loads(run(cli,stripped))
        expected={f["address"] for f in ref["functions"] if f["name"] in ("_private_one","_private_two")}
        found={f["address"] for f in r["functions"] if f["provenance"]=="frame prologue"}
        assert len(expected)==2 and found==expected,(expected,found,r["functions"])
        assert not any(s["name"] in ("_private_one","_private_two") for s in r["symbols"])
    src.write_text("""
.text
.globl _setter
_setter:
  str w1,[x0,#4]
  ret
.globl _unknown
_unknown:
  str w1,[x0,#4]
  str w1,[x0,#8]
  ret
.globl _read_back
_read_back:
  stp x29,x30,[sp,#-16]!
  mov x29,sp
  bl _setter
  ldr w2,[x0,#4]
  bl _unknown
  ldr w0,[x0,#4]
  ldp x29,x30,[sp],#16
  ret
.globl _diamond
_diamond:
  cbz w1,Lother
  add w0,w1,#2
  b Ljoin
Lother:
  sub w0,w1,#1
Ljoin:
  ret
.globl _main
_main:
  mov w0,#0
  ret
""")
    run("clang","-arch","arm64",src,"-o",exe)
    pid=run(admin,"save",exe)
    def inspect():
        return {f["name"]:f for f in json.loads(run(admin,"inspect",pid))["functions"]}
    functions=inspect()
    effects=functions["_read_back"]["callMemory"]
    assert [e["status"] for e in effects]==["reaching","possible alias or intervening write"],effects
    for effect in effects:
        reason=functions["_read_back"]["blockers"][effect["read"]]
        assert "x0 after the call at" in reason and "bounds" in reason,reason
    fn=functions["_diamond"]
    local=next(v for v in fn["locals"] if v["kind"].startswith("local:join:") and "w0" in v["kind"])
    run(admin,"note",pid,fn["address"],local["kind"],"total")
    lines=[r["text"] for r in inspect()["_diamond"]["localLines"]]
    assert sum("total =" in line for line in lines)==2 and any("return total;" in line for line in lines),lines
    src.write_text("""
.text
.globl _setter
_setter:
  movl %esi,4(%rdi)
  ret
.globl _reader
_reader:
  call _setter
  movl 4(%rdi),%eax
  movl 4(%rdx),%ecx
  movl %eax,4(%rdi)
  movl 4(%rdi),%eax
  ret
.globl _main
_main:
  xorl %eax,%eax
  ret
""")
    run("clang","-arch","x86_64",src,"-o",exe)
    pid=run(admin,"save",exe)
    effects=inspect()["_reader"]["callMemory"]
    assert [e["status"] for e in effects]==["reaching","possible alias or intervening write"],effects
print("PASS metadata-free function starts: four recovered, zero false starts in paired fixtures; saved diamond rename and ARM64 definite/uncertain call writes")
