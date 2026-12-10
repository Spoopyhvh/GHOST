"""Validate closed-leaf recovery, optionally against the pinned upstream sources."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
from benchmark import projects

cli = Path(os.environ.get("GHOST_TEST_CLI", "dist/GhostCLI")).resolve()


def run(*args):
    return subprocess.run(args, check=True, capture_output=True, timeout=120).stdout


def report(obj):
    return json.loads(run(cli, obj, "auto", "0", "65536"))


def check_variants(root, arch):
    # Different names, immediates and flag fallbacks exercise semantic matching.
    arm = arch == "arm64"
    ops = ("lsr w9,w0,#4\ncmp w0,#128\nccmp w9,#3,#0,lo\ncset w0,eq" if arm else
           "movl %edi,%eax\nandl $240,%eax\ncmpl $48,%eax\nsete %cl\ncmpl $128,%edi\nsetb %al\norb %cl,%al")
    extra = "str w0,[x1]" if arm else "movb %al,(%rsi)"
    # Changing the destination base or inserting an extra memory effect must
    # prevent the four-byte single-store projection.
    corrupt = "rev w0,w1\nstr w0,[x0]" if arm else "bswap %esi\nmovl %esi,4(%rdi)"
    source = root / "variants.s"
    source.write_text(f".text\n.globl _predicate,_extra,_wrongbase\n_predicate:\n{ops}\nret\n_extra:\n{ops}\n{extra}\nret\n_wrongbase:\n{corrupt}\nret\n")
    obj = root / "variants.o"
    run("clang", "-arch", arch, "-c", source, "-o", obj)
    fs = {f["name"]: f for f in report(obj)["functions"]}
    assert all("integerLeafLines" not in fs[name] for name in ("_wrongbase","_extra"))
    f = fs["_predicate"]
    rebuilt = "\n".join(l["text"] for l in f["integerLeafLines"])
    expected = "(x < 128 && (x >> 4) == 3)" if arm else "(x < 128 || (x & 240) == 48)"
    harness = root / "probe.c"
    # The x86 optimized routine defines the low return byte only.
    harness.write_text(rebuilt + f"\nint main(void){{for(unsigned x=0;x<1024;x++)if(recovered_{int(f['address'],16)}(x)!={expected})return 1;return 0;}}")
    run("clang","-arch",arch,harness,"-o",root/"probe")
    run(root/"probe")


def unpack_sources(archives,root):
    for name,(folder,_,checksum,_) in projects.items():
        archive=archives/(name+".tgz")
        assert hashlib.sha256(archive.read_bytes()).hexdigest()==checksum
        with tarfile.open(archive) as tar:
            for entry in tar:
                parts=Path(entry.name).parts
                if entry.isfile() and parts and parts[0]==folder and ".." not in parts:
                    dest=root/entry.name
                    dest.parent.mkdir(parents=True,exist_ok=True)
                    dest.write_bytes(tar.extractfile(entry).read())


def check_upstream(root,arch,opt):
    recovered=[]
    objects=[]
    expected={"XXH32_hashFromCanonical","XXH32_canonicalFromHash","utf8proc_codepoint_valid"}
    for name,(folder,src,_,_) in projects.items():
        obj=root/(name+".o")
        run("clang","-arch",arch,opt,"-c",root/folder/src,"-o",obj)
        objects.append(obj)
        for f in report(obj)["functions"]:
            symbol=f["name"].removeprefix("_")
            if symbol in expected:
                source="\n".join(l["text"] for l in f["integerLeafLines"])
                recovered.append(re.sub(r"\brecovered_\d+\(", "rebuilt_"+symbol+"(", source))
    assert len(recovered)==3
    harness=root/"oracle.c"
    harness.write_text('#include "xxHash-0.8.2/xxhash.h"\n#include "utf8proc-2.9.0/utf8proc.h"\n#include <string.h>\n#include <limits.h>\n'+"\n".join(recovered)+r"""
_Static_assert(_Alignof(XXH32_canonical_t)==1, "unaligned oracle requires byte alignment");
static int predicate(int x) {
    return rebuilt_utf8proc_codepoint_valid((unsigned)x) == utf8proc_codepoint_valid(x);
}
int main(void) {
    for (int x=0;x<=0x10ffff;x++) if(!predicate(x))return 1;
    const int edges[]={INT_MIN,-65536,-2,-1,0x110000,0x110001,INT_MAX};
    for(unsigned i=0;i<sizeof(edges)/sizeof(edges[0]);i++)if(!predicate(edges[i]))return 2;
    unsigned seed=0xa17b4c29u;
    for(unsigned k=0;k<1024;k++) {
        seed=1664525u*seed+1013904223u;
        unsigned word=k==0?0:k==1?UINT_MAX:k==2?0x80000000u:seed;
        for(unsigned offset=1;offset<=8;offset++) {
            _Alignas(16) unsigned char src[24], original[24], rebuilt[24], expected[24];
            for(unsigned i=0;i<24;i++){src[i]=(unsigned char)(seed>>(8*(i%4)));original[i]=rebuilt[i]=expected[i]=(unsigned char)(seed+i*29);}
            // The reader sees independent input bytes, never the writer's output.
            XXH32_canonical_t input;
            memcpy(&input,src+offset,4);
            unsigned read=rebuilt_XXH32_hashFromCanonical(src+offset);
            if(read!=XXH32_hashFromCanonical(&input))return 3;
            XXH32_canonicalFromHash((XXH32_canonical_t*)(original+offset),word);
            rebuilt_XXH32_canonicalFromHash(rebuilt+offset,word);
            for(unsigned i=0;i<4;i++)expected[offset+i]=(unsigned char)(word>>(24-8*i));
            if(memcmp(original,rebuilt,24)||memcmp(expected,rebuilt,24))return 4;
        }
    }
    return 0;
}
""")
    run("clang","-arch",arch,"-O2",harness,*objects,"-o",root/"oracle")
    run(root/"oracle")
    print(arch,opt,"passed 1,114,112 Unicode code points, 7 out-of-range inputs and 8,192 guarded conversions per direction",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archives",type=Path)
    args=parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        root=Path(folder)
        if args.archives:unpack_sources(args.archives,root)
        for arch in ("arm64","x86_64"):
            check_variants(root,arch)
            if args.archives:
                for opt in ("-O2","-Os"):check_upstream(root,arch,opt)
    print("Alternate predicates and rejected memory-effect variants passed on both architectures.")
