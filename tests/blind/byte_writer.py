"""Differential checks for acyclic native byte writers."""
import argparse
import struct
from pathlib import Path
import tempfile
from integer_leaves import report, run, unpack_sources


def recovered(fn):
    return "\n".join(row["text"] for row in fn["integerLeafLines"]).replace(
        "recovered_"+str(int(fn["address"],16))+"(", "rebuilt(")


def independent(root):
    # The two paths merge with different definitions of the same register.
    good = """cmp w0,#25
b.hi Lhigh
mov w10,#65
b Ljoin
Lhigh:
and w10,w0,#31
Ljoin:
strb w10,[x1,#2]
mov w0,w10
ret"""
    cases = {
        "split": good,
        "missing": good.replace("and w10,w0,#31","mov w9,#1"),
        "pointer": good.replace("mov w10,#65","mov w1,#65"),
        "flags": good.replace("cmp w0,#25","mov w8,#25"),
        "incoming_high_bits": good.replace("mov w0,w10","mov w9,w10"),
        "backedge": good.replace("mov w0,w10","cbnz w0,Ljoin\nmov w0,w10"),
    }
    src=root/"independent.s"
    src.write_text(".text\n"+"\n".join(
        f".globl _{name}\n_{name}:\n"+body.replace("Lhigh","Lhigh"+name).replace("Ljoin","Ljoin"+name)
        for name,body in cases.items()))
    obj=root/"independent.o"
    run("clang","-arch","arm64","-c",src,"-o",obj)
    funcs={f["name"]:f for f in report(obj)["functions"]}
    for name in cases:
        assert bool(funcs["_"+name].get("integerLeafLines"))==(name=="split"),name
    harness=root/"independent.c"
    harness.write_text("#include <string.h>\n"+recovered(funcs["_split"])+"""
extern unsigned long long split(unsigned, unsigned char*);
int main(void){
    for(unsigned x=0;x<65536;x++){
        unsigned char a[7],b[7],expected[7];
        memset(a,0x93,7);memset(b,0x93,7);memset(expected,0x93,7);
        expected[3]=x>25?(x&31):65;
        unsigned long long left=split(x,a+1),right=rebuilt(x,b+1);
        if(left!=right || right!=expected[3] || memcmp(a,b,7) || memcmp(b,expected,7))return 1;
    }
    return 0;
}
""")
    run("clang","-arch","arm64","-O2",harness,obj,"-o",root/"probe")
    run(root/"probe")
    print("Independent branch/join writer passed 65,536 inputs; five incomplete or unsupported variants declined.")


def check_linked_literal(root, obj, name, expected):
    main=root/"main.c"
    main.write_text('extern int puts(const char *); int main(void){return puts("fixture");}')
    named=root/(name+"-linked")
    run("clang","-arch","x86_64",main,obj,"-o",named)
    fn=next(f for f in report(named)["functions"] if f["name"]=="_write")
    assert bool(fn.get("integerLeafLines"))==expected,name
    if not expected:
        return
    stripped=root/(name+"-stripped")
    run("strip","-o",stripped,named)
    def projection(path):
        found=next(f for f in report(path)["functions"] if f["address"]==fn["address"])
        return found.get("integerLeafLines")
    assert projection(stripped)==fn["integerLeafLines"]
    # Mark __TEXT as a segment with dyld chains. Static literal folding must
    # decline even though the section permissions and mask bytes still match.
    data=bytearray(named.read_bytes())
    cursor=32
    segments=[]
    fixups=None
    for _ in range(struct.unpack_from("<I",data,16)[0]):
        cmd,size=struct.unpack_from("<II",data,cursor)
        if cmd==0x19:
            segments.append(bytes(data[cursor+8:cursor+24]).rstrip(b"\0"))
        if cmd==0x80000034:
            fixups=struct.unpack_from("<I",data,cursor+8)[0]
        cursor+=size
    assert fixups is not None
    starts=fixups+struct.unpack_from("<I",data,fixups+4)[0]
    entry=starts+4+4*segments.index(b"__TEXT")
    assert struct.unpack_from("<I",data,entry)[0]==0
    struct.pack_into("<I",data,entry,4)
    changed=root/"with-text-fixups"
    changed.write_bytes(data)
    assert not projection(changed)


def x86_literals(root):
    body = """testl %edi,%edi
js Lzero
movd %edi,%xmm0
por Lmask(%rip),%xmm0
movd %xmm0,(%rsi)
movl $4,%eax
ret
Lzero:
xorl %eax,%eax
ret
"""
    literal = ".section __TEXT,__literal16,16byte_literals"
    for name, section, asm in [
        ("literal", literal, body),
        ("mutable", ".data", body),
        ("external", literal, body.replace("por Lmask","por _unknown")),
        ("undefined", literal, body.replace("movd %edi","movd %ecx")),
    ]:
        src=root/(name+".s")
        src.write_text(".text\n.globl _write\n_write:\n"+asm+section+
                       "\n.p2align 4\nLmask:\n.long 0x51423324,0,0,0\n")
        obj=root/(name+".o")
        run("clang","-arch","x86_64","-c",src,"-o",obj)
        fn=next(f for f in report(obj)["functions"] if f["name"]=="_write")
        assert bool(fn.get("integerLeafLines"))==(name=="literal"),name
        if name in ("literal","mutable"):
            check_linked_literal(root,obj,name,name=="literal")
        if name=="literal":
            harness=root/"literal.c"
            harness.write_text(recovered(fn)+"""
int main(void) {
    for(unsigned i=0;i<65536;i++) {
        unsigned char out[6]={93,0,0,0,0,93};
        if(rebuilt(i,out+1)!=4 || out[0]!=93 || out[5]!=93)return 1;
        for(unsigned j=0;j<4;j++)
            if(out[j+1]!=(unsigned char)((i|0x51423324u)>>(8*j)))return 2;
        if(rebuilt(0x80000000u,0)!=0)return 3;
    }
    return 0;
}
""")
            run("clang","-O2",harness,"-o",root/"literal")
            run(root/"literal")
    print("Independent x86-64 literal writer passed 65,536 inputs and three unsupported variants.")


def upstream(root,opt,arch):
    upstream_dir=root/"utf8proc-2.9.0"
    obj=root/"utf8proc.o"
    run("clang","-arch",arch,opt,"-c",upstream_dir/"utf8proc.c","-o",obj)
    fn=next(f for f in report(obj)["functions"] if f["name"]=="_utf8proc_encode_char")
    variants=[("object",fn)]
    if arch=="x86_64":
        main=root/"main.c"
        main.write_text("int main(void){return 0;}")
        named=root/"utf8proc-linked"
        run("clang","-arch",arch,main,obj,"-o",named)
        named_fn=next(f for f in report(named)["functions"] if f["name"]==fn["name"])
        stripped=root/"utf8proc-stripped"
        run("strip","-o",stripped,named)
        stripped_fn=next(f for f in report(stripped)["functions"] if f["address"]==named_fn["address"])
        variants.extend([("linked",named_fn),("stripped",stripped_fn)])
    checks="""
static int check(int cp){
    unsigned char a[24],b[24],before[24];
    unsigned offset=1+((unsigned)cp%8);
    for(unsigned i=0;i<sizeof(a);i++)a[i]=b[i]=before[i]=(unsigned char)((unsigned)cp+37*i);
    long original=utf8proc_encode_char(cp,a+offset);
    unsigned long long translated=rebuilt((unsigned)cp,b+offset);
    if(original<0 || original>4 || translated!=(unsigned long long)original || memcmp(a,b,sizeof(a)))return 1;
    for(unsigned i=0;i<sizeof(b);i++)if((i<offset || i>=offset+translated) && b[i]!=before[i])return 2;
    return 0;
}
int main(void){
    for(int cp=0;cp<=0x10ffff;cp++)if(check(cp))return 1;
    const int extra[]={INT_MIN,-65536,-2,-1,0x110000,0x110001,INT_MAX};
    for(unsigned i=0;i<sizeof(extra)/sizeof(extra[0]);i++)if(check(extra[i]))return 2;
    return 0;
}
"""
    harness=root/"encoder.c"
    for mode,fn in variants:
        includes='#include "utf8proc.h"\n#include <limits.h>\n#include <string.h>\n'
        harness.write_text(includes+recovered(fn)+checks)
        run("clang","-arch",arch,"-O2","-I",upstream_dir,harness,obj,"-o",root/"encoder")
        run(root/"encoder")
        print(arch,opt,mode,"passed 1,114,112 code points and seven out-of-range inputs, including return counts and guards.")


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archives",type=Path)
    args=parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        root=Path(folder)
        independent(root)
        x86_literals(root)
        if args.archives:
            unpack_sources(args.archives,root)
            for arch in ("arm64","x86_64"):
                for opt in ("-O2","-Os"):upstream(root,opt,arch)
