"""Check every trusted register list against hand-written ISA expectations.

Each row is "assembly ; registers read ; registers written". Reads may be
over-reported. Writes must match exactly: a missing write would let a stale
value survive.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
F = "flags"

ARM = f"""
adc x0,x1,x2;x1 x2 {F};x0
adcs x0,x1,x2;x1 x2 {F};x0 {F}
add x0,x1,w2,uxth;x1 x2;x0
add x29,sp,#16;sp;x29
adds x0,x1,w2,uxth;x1 x2;x0 {F}
adr x0,_t;;x0
adrp x0,_t@PAGE;;x0
and w0,w1,w2,ror #3;x1 x2;x0
ands x0,x1,x2,lsl #3;x1 x2;x0 {F}
asr x0,x1,x2;x1 x2;x0
bfi w0,w1,#3,#4;x0 x1;x0
bfxil x0,x1,#3,#4;x0 x1;x0
bic x0,x1,x2;x1 x2;x0
bics x0,x1,x2;x1 x2;x0 {F}
ccmn w0,#5,#0,ne;x0 {F};{F}
ccmp x0,x1,#0,ne;x0 x1 {F};{F}
cinc w0,w1,ne;x1 {F};x0
cinv w0,w1,ne;x1 {F};x0
clz x0,x1;x1;x0
cls x0,x1;x1;x0
cmn x0,w1,uxth;x0 x1;{F}
cmp x0,x1,lsl #2;x0 x1;{F}
cneg x0,x1,ne;x1 {F};x0
csel x0,x1,x2,ne;x1 x2 {F};x0
cset w0,ne;{F};x0
csetm x0,eq;{F};x0
csinc x0,x1,x2,ne;x1 x2 {F};x0
csinv x0,x1,x2,ne;x1 x2 {F};x0
csneg x0,x1,x2,ne;x1 x2 {F};x0
eon x0,x1,x2;x1 x2;x0
eor x0,x1,x2,ror #4;x1 x2;x0
extr x0,x1,x2,#5;x1 x2;x0
fabs d0,d1;v1;v0
fadd d0,d1,d2;v1 v2;v0
fccmp d0,d1,#0,ne;v0 v1 {F};{F}
fcmp d0,d1;v0 v1;{F}
fcsel d0,d1,d2,ne;v1 v2 {F};v0
fcvt s0,d1;v1;v0
fcvtzs x0,d1;v1;x0
fcvtzu w0,s1;v1;x0
fdiv s0,s1,s2;v1 v2;v0
fmadd d0,d1,d2,d3;v1 v2 v3;v0
fmax d0,d1,d2;v1 v2;v0
fmin d0,d1,d2;v1 v2;v0
fmov x0,d1;v1;x0
fmov d0,x1;x1;v0
fmsub d0,d1,d2,d3;v1 v2 v3;v0
fmul v0.4s,v1.4s,v2.4s;v1 v2;v0
fneg d0,d1;v1;v0
fsqrt d0,d1;v1;v0
fsub d0,d1,d2;v1 v2;v0
ldp x0,x1,[x2];x2;x0 x1
ldp x0,x1,[x2],#16;x2;x0 x1 x2
ldp x29,x30,[sp],#16;sp;x29 x30 sp
ldp d8,d9,[sp,#16];sp;v8 v9
ldpsw x0,x1,[x2,#8]!;x2;x0 x1 x2
ldr x0,[x1,#8]!;x1;x0 x1
ldr x0,[x1,x2,lsl #3];x1 x2;x0
ldr q0,[x1],#16;x1;v0 x1
ldrb w0,[x1],#1;x1;x0 x1
ldrb w0,[x1,w2,uxtw];x1 x2;x0
ldrh w0,[x1,#2]!;x1;x0 x1
ldrsb x0,[x1],#1;x1;x0 x1
ldrsh w0,[x1],#2;x1;x0 x1
ldrsw x0,[x1],#4;x1;x0 x1
ldur x0,[x1,#-8];x1;x0
ldurb w0,[x1,#-1];x1;x0
ldurh w0,[x1,#-2];x1;x0
ldursb x0,[x1,#-1];x1;x0
ldursh x0,[x1,#-2];x1;x0
ldursw x0,[x1,#-4];x1;x0
lsl x0,x1,x2;x1 x2;x0
lsr x0,x1,x2;x1 x2;x0
madd x0,x1,x2,x3;x1 x2 x3;x0
mneg x0,x1,x2;x1 x2;x0
mov x0,sp;sp;x0
mov v0.b[1],w1;v0 x1;v0
mov v0.16b,v1.16b;v1;v0
movk x0,#1,lsl #16;x0;x0
msub x0,x1,x2,x3;x1 x2 x3;x0
mul x0,x1,x2;x1 x2;x0
mvn x0,x1;x1;x0
neg x0,x1;x1;x0
negs x0,x1;x1;x0 {F}
nop;;
orn x0,x1,x2;x1 x2;x0
orr x0,x1,x2,ror #3;x1 x2;x0
rbit x0,x1;x1;x0
rev x0,x1;x1;x0
rev16 x0,x1;x1;x0
rev32 x0,x1;x1;x0
ror x0,x1,x2;x1 x2;x0
sbc x0,x1,x2;x1 x2 {F};x0
sbcs x0,x1,x2;x1 x2 {F};x0 {F}
sbfiz x0,x1,#3,#4;x1;x0
sbfx x0,x1,#3,#4;x1;x0
scvtf d0,x1;x1;v0
sdiv x0,x1,x2;x1 x2;x0
smaddl x0,w1,w2,x3;x1 x2 x3;x0
smsubl x0,w1,w2,x3;x1 x2 x3;x0
smulh x0,x1,x2;x1 x2;x0
smull x0,w1,w2;x1 x2;x0
stp x0,x1,[x2],#16;x0 x1 x2;x2
stp x29,x30,[sp,#-16]!;x29 x30 sp;sp
stp d8,d9,[sp,#16];v8 v9 sp;
str x0,[x1],#8;x0 x1;x1
str x0,[x1,x2];x0 x1 x2;
strb w0,[x1,#1]!;x0 x1;x1
strh w0,[x1];x0 x1;
stur q0,[x1,#-8];v0 x1;
sturb w0,[x1,#-1];x0 x1;
sturh w0,[x1,#-2];x0 x1;
sub x0,x1,w2,sxth;x1 x2;x0
subs x0,x1,x2,lsl #3;x1 x2;x0 {F}
sxtb x0,w1;x1;x0
sxth x0,w1;x1;x0
sxtw x0,w1;x1;x0
tst x0,x1,lsl #3;x0 x1;{F}
ubfiz x0,x1,#3,#4;x1;x0
ubfx x0,x1,#3,#4;x1;x0
ucvtf s0,w1;x1;v0
udiv x0,x1,x2;x1 x2;x0
umaddl x0,w1,w2,x3;x1 x2 x3;x0
umsubl x0,w1,w2,x3;x1 x2 x3;x0
umulh x0,x1,x2;x1 x2;x0
umull x0,w1,w2;x1 x2;x0
uxtb w0,w1;x1;x0
uxth w0,w1;x1;x0
"""

CONDITIONS = "a ae b be e g ge l le ne no np ns o p s".split()
X86 = f"""
adc rax,rbx;rax rbx {F};rax {F}
add rax,[rbx+rcx*4];rax rbx rcx;rax {F}
add [rbx],rax;rax rbx;{F}
addsd xmm0,xmm1;xmm0 xmm1;xmm0
addss xmm0,[rax];xmm0 rax;xmm0
and rax,[rbx];rax rbx;rax {F}
andpd xmm0,xmm1;xmm0 xmm1;xmm0
andps xmm0,xmm1;xmm0 xmm1;xmm0
bsf rax,rbx;rax rbx;rax {F}
bsr rax,rbx;rax rbx;rax {F}
bswap rax;rax;rax
bt rax,rbx;rax rbx;{F}
cdq;rax;rax rdx
cdqe;rax;rax
cmp [rax],bl;rax rbx;{F}
comisd xmm0,xmm1;xmm0 xmm1;{F}
comiss xmm0,xmm1;xmm0 xmm1;{F}
cqo;rax;rax rdx
cvtsd2ss xmm0,xmm1;xmm0 xmm1;xmm0
cvtsi2sd xmm0,rax;xmm0 rax;xmm0
cvtsi2ss xmm0,eax;xmm0 rax;xmm0
cvtss2sd xmm0,xmm1;xmm0 xmm1;xmm0
cvttsd2si rax,xmm1;xmm1;rax
cvttss2si eax,xmm1;xmm1;rax
cwde;rax;rax
dec qword ptr [rax];rax;{F}
div rbx;rax rdx rbx;rax rdx {F}
div bl;rax rbx;rax {F}
divsd xmm0,xmm1;xmm0 xmm1;xmm0
divss xmm0,xmm1;xmm0 xmm1;xmm0
endbr64;;
idiv dword ptr [rcx];rax rdx rcx;rax rdx {F}
imul rax,rbx,7;rbx;rax {F}
imul rbx;rax rbx;rax rdx {F}
imul rax,[rbx];rax rbx;rax {F}
inc bl;rbx;rbx {F}
lea rax,[rbx+rcx*8+4];rbx rcx;rax
leave;rbp;rbp rsp
mov al,1;rax;rax
mov ah,bl;rax rbx;rax
mov ax,[rbx];rax rbx;rax
mov r8b,cl;r8 rcx;r8
mov eax,[rbx];rbx;rax
mov [rbx],rax;rax rbx;
movabs rax,0x1122334455667788;;rax
movapd xmm0,xmm1;xmm1;xmm0
movaps [rax],xmm1;xmm1 rax;
movd eax,xmm1;xmm1;rax
movd xmm0,eax;rax;xmm0
movdqa xmm0,xmm1;xmm1;xmm0
movdqu xmm0,[rax];rax;xmm0
movq rax,xmm1;xmm1;rax
movsd xmm0,[rax];rax;xmm0
movsd xmm0,xmm1;xmm0 xmm1;xmm0
movsd [rax],xmm0;xmm0 rax;
movss xmm0,[rax];rax;xmm0
movsx eax,bl;rbx;rax
movsx ax,bl;rax rbx;rax
movsxd rax,ebx;rbx;rax
movupd xmm0,[rax];rax;xmm0
movups [rax],xmm0;xmm0 rax;
movzx eax,byte ptr [rbx];rbx;rax
mul rbx;rax rbx;rax rdx {F}
mulsd xmm0,xmm1;xmm0 xmm1;xmm0
mulss xmm0,xmm1;xmm0 xmm1;xmm0
neg rax;rax;rax {F}
nop;;
not rax;rax;rax
or [rax],rbx;rax rbx;{F}
orps xmm0,xmm1;xmm0 xmm1;xmm0
pop r12;rsp;r12 rsp
push rbx;rbx rsp;rsp
pxor xmm0,xmm1;xmm0 xmm1;xmm0
rol rax,cl;rax rcx;rax {F}
ror rax,3;rax;rax {F}
sar rax,cl;rax rcx;rax {F}
sbb rax,rbx;rax rbx {F};rax {F}
shl rax,cl;rax rcx;rax {F}
shld rax,rbx,cl;rax rbx rcx;rax {F}
shr rax,cl;rax rcx;rax {F}
shrd rax,rbx,3;rax rbx;rax {F}
sqrtsd xmm0,xmm1;xmm0 xmm1;xmm0
sqrtss xmm0,xmm1;xmm0 xmm1;xmm0
sub rsp,16;rsp;rsp {F}
subsd xmm0,xmm1;xmm0 xmm1;xmm0
subss xmm0,xmm1;xmm0 xmm1;xmm0
test [rax],rbx;rax rbx;{F}
ucomisd xmm0,xmm1;xmm0 xmm1;{F}
ucomiss xmm0,[rax];xmm0 rax;{F}
xchg rax,rbx;rax rbx;rax rbx
xchg [rcx],rax;rax rcx;rax
xor rax,[rbx];rax rbx;rax {F}
xorpd xmm0,xmm1;xmm0 xmm1;xmm0
xorps xmm0,xmm1;xmm0 xmm1;xmm0
""" + "".join(f"cmov{c} rax,rbx;rax rbx {F};rax\nset{c} cl;{F} rcx;rcx\n" for c in CONDITIONS)

# Lists that are wrong or incomplete in Capstone. All must clobber everything.
UNTRUSTED = {
    "arm64": ["svc #0x80", "ldadd x0,x1,[x2]", "casal x0,x1,[x2]", "swp x0,x1,[x2]",
              "msr nzcv,x0", "ld1 {v0.16b},[x1],#16", "dc zva,x0"],
    "x86_64": ["syscall", "cpuid", "lock cmpxchg [rdi],rcx", "rep stosb", "enter 16,0",
               "fld qword ptr [rdi]", "vgatherdps xmm0,[rax+xmm1*4],xmm2", "popfq", "xsave [rdi]"]}


def run(args, **kwargs):
    return subprocess.run(args, check=True, capture_output=True, text=True, timeout=60, **kwargs).stdout


def decode(tmp, arch, lines):
    source, obj = tmp / "case.s", tmp / "case.o"
    prefix = ".intel_syntax noprefix\n" if arch == "x86_64" else ""
    source.write_text(prefix + ".globl _t\n.p2align 2\n_t:\n" + "\n".join(lines) + "\n")
    flags = ["-march=armv8.5-a+lse"] if arch == "arm64" else []
    run(["clang", "-arch", arch, *flags, "-c", source, "-o", obj])
    rows = json.loads(run([CLI, obj]))["instructions"]
    assert len(rows) == len(lines), (arch, len(rows), len(lines))
    return rows


def main():
    header = (ROOT / "Sources/GhostCore/RegisterEffects.hpp").read_text()
    with tempfile.TemporaryDirectory(prefix="ghost-effects-") as temp:
        tmp = Path(temp)
        tool = tmp / "effects"
        run(["clang++", "-std=c++23", ROOT / "tests/best_effort_effects.cpp", "-o", tool])

        def effects(arch, rows):
            text = "".join("|".join([r["mnemonic"], r["operands"], ",".join(r["reads"]),
                                     ",".join(r["writes"])]) + "\n" for r in rows)
            out = run([tool, arch], input=text).splitlines()
            return [(k, set(filter(None, r.split(","))), set(filter(None, w.split(","))))
                    for k, r, w in (line.split("|") for line in out)]

        problems = []
        for arch, table, name in (("arm64", ARM, "armChecked"), ("x86_64", X86, "x86Checked")):
            cases = [line.split(";") for line in table.strip().splitlines()]
            rows = decode(tmp, arch, [c[0] for c in cases])
            for (asm, reads, writes), row, (kind, r, w) in zip(cases, rows, effects(arch, rows)):
                if kind != "known" or w != set(writes.split()) or not set(reads.split()) <= r:
                    problems.append((arch, asm, row["mnemonic"], kind, "reads", sorted(r), "writes", sorted(w)))
            checked = set(re.findall(r'"(\w+)"', re.search(name + r" = \{(.*?)\};", header, re.S)[1]))
            missing = checked - {r["mnemonic"] for r in rows}
            if missing:
                problems.append((arch, "trusted without a check", sorted(missing)))
            rows = decode(tmp, arch, UNTRUSTED[arch])
            for asm, (kind, _, _) in zip(UNTRUSTED[arch], effects(arch, rows)):
                if kind != "clobber":
                    problems.append((arch, asm, "must clobber everything"))
            print(f"{arch}: {len(cases)} register lists checked, {len(checked)} trusted mnemonics, "
                  f"{len(rows)} untrusted encodings")
        assert not problems, "\n" + "\n".join(map(str, problems))


main()
print("PASS best-effort register effects")
