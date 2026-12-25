"""Typed loads and stores, and when a stored value may be used again."""
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = os.environ.get("GHOST_TEST_CLI", ROOT / "dist/GhostCLI")
GONE, SURE, LIKELY = None, "modeled", "inferred"

# name: expected claim about the last load, ARM64 body, x86-64 body.
# The claim is hand-written: GONE means nothing may be said about the value.
SLOTS = {
    "same_slot": (SURE, "sub sp,sp,#32\n str x0,[sp,#8]\n ldr x0,[sp,#8]\n add sp,sp,#32\n ret",
                  "sub rsp,24\n mov [rsp+8],rdi\n mov rax,[rsp+8]\n add rsp,24\n ret"),
    # Rule 3: exact offset and width, nothing in between.
    "narrower": (GONE, "sub sp,sp,#32\n str x0,[sp,#8]\n ldr w0,[sp,#8]\n add sp,sp,#32\n ret",
                 "sub rsp,24\n mov [rsp+8],rdi\n mov eax,[rsp+8]\n add rsp,24\n ret"),
    "wider": (GONE, "sub sp,sp,#32\n str w0,[sp,#8]\n str w1,[sp,#12]\n ldr x0,[sp,#8]\n add sp,sp,#32\n ret",
              "sub rsp,24\n mov [rsp+8],edi\n mov [rsp+12],esi\n mov rax,[rsp+8]\n add rsp,24\n ret"),
    "shifted": (GONE, "sub sp,sp,#32\n str x0,[sp,#8]\n ldur x0,[sp,#12]\n add sp,sp,#32\n ret",
                "sub rsp,24\n mov [rsp+8],rdi\n mov rax,[rsp+12]\n add rsp,24\n ret"),
    "overlap_middle": (GONE, "sub sp,sp,#32\n str x0,[sp,#8]\n strb w1,[sp,#11]\n ldr x0,[sp,#8]\n add sp,sp,#32\n ret",
                       "sub rsp,24\n mov [rsp+8],rdi\n mov [rsp+11],sil\n mov rax,[rsp+8]\n add rsp,24\n ret"),
    "overlap_below": (GONE, "sub sp,sp,#32\n str x0,[sp,#8]\n stur x1,[sp,#1]\n ldr x0,[sp,#8]\n add sp,sp,#32\n ret",
                      "sub rsp,24\n mov [rsp+8],rdi\n mov [rsp+1],rsi\n mov rax,[rsp+8]\n add rsp,24\n ret"),
    "overlap_vector": (GONE, "sub sp,sp,#32\n str x0,[sp,#8]\n str q0,[sp]\n ldr x0,[sp,#8]\n add sp,sp,#32\n ret",
                       "sub rsp,24\n mov [rsp+8],rdi\n movups [rsp],xmm0\n mov rax,[rsp+8]\n add rsp,24\n ret"),
    # The first bytes still hold the old value, the last ones do not.
    "overlap_vector_end": (GONE, "sub sp,sp,#32\n str x0,[sp,#8]\n str s0,[sp,#12]\n ldr x0,[sp,#8]\n add sp,sp,#32\n ret",
                           "sub rsp,24\n mov [rsp+8],rdi\n movss [rsp+12],xmm0\n mov rax,[rsp+8]\n add rsp,24\n ret"),
    "neighbour": (SURE, "sub sp,sp,#32\n str x0,[sp,#8]\n str x1,[sp,#16]\n strb w1,[sp,#7]\n ldr x0,[sp,#8]\n add sp,sp,#32\n ret",
                  "sub rsp,24\n mov [rsp+8],rdi\n mov [rsp+16],rsi\n mov [rsp+7],sil\n mov rax,[rsp+8]\n add rsp,24\n ret"),
    # One slot through the stack pointer and the frame pointer.
    "two_names": (SURE, "stp x29,x30,[sp,#-32]!\n mov x29,sp\n str x0,[x29,#24]\n ldr x0,[sp,#24]\n ldp x29,x30,[sp],#32\n ret",
                  "push rbp\n mov rbp,rsp\n sub rsp,16\n mov [rbp-8],rdi\n mov rax,[rsp+8]\n add rsp,16\n pop rbp\n ret"),
    "two_names_changed": (GONE, "stp x29,x30,[sp,#-32]!\n mov x29,sp\n str x0,[sp,#24]\n strb w1,[x29,#25]\n ldr x0,[sp,#24]\n ldp x29,x30,[sp],#32\n ret",
                          "push rbp\n mov rbp,rsp\n sub rsp,16\n mov [rsp+8],rdi\n mov [rbp-7],sil\n mov rax,[rsp+8]\n add rsp,16\n pop rbp\n ret"),
    # Rule 4: stores through other pointers.
    "unknown_store": (LIKELY, "sub sp,sp,#32\n str x0,[sp,#8]\n str x2,[x1]\n ldr x0,[sp,#8]\n add sp,sp,#32\n ret",
                      "sub rsp,24\n mov [rsp+8],rdi\n mov [rsi],rdx\n mov rax,[rsp+8]\n add rsp,24\n ret"),
    "indexed_frame": (GONE, "sub sp,sp,#32\n str x0,[sp,#8]\n str x2,[sp,x1,lsl #3]\n ldr x0,[sp,#8]\n add sp,sp,#32\n ret",
                      "sub rsp,24\n mov [rsp+8],rdi\n mov [rsp+rsi*8],rdx\n mov rax,[rsp+8]\n add rsp,24\n ret"),
    # Rule 5: the address of the slot is stored, then something is written.
    "address_stored": (GONE, "sub sp,sp,#32\n str x0,[sp,#8]\n add x9,sp,#8\n str x9,[x1]\n str x2,[x3]\n ldr x0,[sp,#8]\n add sp,sp,#32\n ret",
                       "sub rsp,24\n mov [rsp+8],rdi\n lea r9,[rsp+8]\n mov [rsi],r9\n mov [rdx],rcx\n mov rax,[rsp+8]\n add rsp,24\n ret"),
    "address_stored_local": (GONE, "sub sp,sp,#48\n str x0,[sp,#8]\n add x9,sp,#8\n str x9,[sp,#24]\n ldr x10,[sp,#24]\n str x2,[x10]\n ldr x0,[sp,#8]\n add sp,sp,#48\n ret",
                             "sub rsp,40\n mov [rsp+8],rdi\n lea r9,[rsp+8]\n mov [rsp+24],r9\n mov r10,[rsp+24]\n mov [r10],rdx\n mov rax,[rsp+8]\n add rsp,40\n ret"),
    "address_merged": (GONE, "sub sp,sp,#32\n str x0,[sp,#8]\n mov x9,x1\n cbz x2,1f\n add x9,sp,#8\n1: str x2,[x9]\n ldr x0,[sp,#8]\n add sp,sp,#32\n ret",
                       "sub rsp,24\n mov [rsp+8],rdi\n mov r9,rsi\n test rdx,rdx\n je 1f\n lea r9,[rsp+8]\n1: mov [r9],rdx\n mov rax,[rsp+8]\n add rsp,24\n ret"),
    "address_merged_only": (GONE, "sub sp,sp,#32\n str x0,[sp,#8]\n mov x9,x1\n cbz x2,1f\n add x9,sp,#8\n1: str x2,[x3]\n ldr x0,[sp,#8]\n ldrb w9,[x9]\n add sp,sp,#32\n ret",
                            "sub rsp,24\n mov [rsp+8],rdi\n mov r9,rsi\n test rdx,rdx\n je 1f\n lea r9,[rsp+8]\n1: mov [rcx],rdx\n mov rax,[rsp+8]\n movzx r9d,byte ptr [r9]\n add rsp,24\n ret"),
    "address_computed": (GONE, "sub sp,sp,#32\n str x0,[sp,#8]\n add x9,sp,#8\n rev x9,x9\n str x9,[x1]\n str x2,[x3]\n ldr x0,[sp,#8]\n add sp,sp,#32\n ret",
                         "sub rsp,24\n mov [rsp+8],rdi\n lea r9,[rsp+8]\n bswap r9\n mov [rsi],r9\n mov [rdx],rcx\n mov rax,[rsp+8]\n add rsp,24\n ret"),
    # The address escapes at the end of the loop, so the store at its start
    # can reach the slot from the second iteration on.
    "loop_escape": (GONE, "sub sp,sp,#32\n str x0,[sp,#8]\n add x9,sp,#8\n1: str x2,[x3]\n ldr x0,[sp,#8]\n str x9,[x1]\n subs x2,x2,#1\n b.ne 1b\n add sp,sp,#32\n ret",
                    "sub rsp,24\n mov [rsp+8],rdi\n lea r9,[rsp+8]\n1: mov [rcx],rdx\n mov rax,[rsp+8]\n mov [rsi],r9\n sub rdx,1\n jne 1b\n add rsp,24\n ret"),
    # The same, but the escaping store itself leaves the slot alone.
    "loop_escape_local": (GONE, "sub sp,sp,#48\n str x0,[sp,#8]\n add x9,sp,#8\n1: str x2,[x3]\n ldr x0,[sp,#8]\n str x9,[sp,#24]\n subs x2,x2,#1\n b.ne 1b\n add sp,sp,#48\n ret",
                          "sub rsp,40\n mov [rsp+8],rdi\n lea r9,[rsp+8]\n1: mov [rcx],rdx\n mov rax,[rsp+8]\n mov [rsp+24],r9\n sub rdx,1\n jne 1b\n add rsp,40\n ret"),
    "loop_changed": (GONE, "sub sp,sp,#32\n str x0,[sp,#8]\n1: ldr x0,[sp,#8]\n add x9,x0,#1\n str x9,[sp,#8]\n subs x2,x2,#1\n b.ne 1b\n add sp,sp,#32\n ret",
                     "sub rsp,24\n mov [rsp+8],rdi\n1: mov rax,[rsp+8]\n lea r9,[rax+1]\n mov [rsp+8],r9\n sub rdx,1\n jne 1b\n add rsp,24\n ret"),
    "loop_same": (SURE, "sub sp,sp,#32\n str x1,[sp,#8]\n1: ldr x0,[sp,#8]\n subs x2,x2,#1\n b.ne 1b\n add sp,sp,#32\n ret",
                  "sub rsp,24\n mov [rsp+8],rsi\n1: mov rax,[rsp+8]\n sub rdx,1\n jne 1b\n add rsp,24\n ret"),
    "one_path": (GONE, "sub sp,sp,#32\n str x0,[sp,#8]\n cbz x2,1f\n str x1,[sp,#8]\n1: ldr x0,[sp,#8]\n add sp,sp,#32\n ret",
                 "sub rsp,24\n mov [rsp+8],rdi\n test rdx,rdx\n je 1f\n mov [rsp+8],rsi\n1: mov rax,[rsp+8]\n add rsp,24\n ret"),
    # Rule 6: calls.
    "call_kept": (LIKELY, "sub sp,sp,#48\n str x30,[sp,#32]\n str x0,[sp,#16]\n bl _ext\n ldr x30,[sp,#32]\n ldr x0,[sp,#16]\n add sp,sp,#48\n ret",
                  "sub rsp,24\n mov [rsp+16],rdi\n call _ext\n mov rax,[rsp+16]\n add rsp,24\n ret"),
    "call_escaped": (GONE, "sub sp,sp,#48\n str x30,[sp,#32]\n str x0,[sp,#16]\n add x0,sp,#16\n bl _ext\n ldr x30,[sp,#32]\n ldr x0,[sp,#16]\n add sp,sp,#48\n ret",
                     "sub rsp,24\n mov [rsp+16],rdi\n lea rdi,[rsp+16]\n call _ext\n mov rax,[rsp+16]\n add rsp,24\n ret"),
    # Only its neighbour's address is passed. It could be the same object.
    "call_neighbour": (GONE, "sub sp,sp,#48\n str x30,[sp,#32]\n str x0,[sp,#24]\n str x1,[sp,#16]\n add x0,sp,#16\n bl _ext\n ldr x30,[sp,#32]\n ldr x0,[sp,#24]\n add sp,sp,#48\n ret",
                       "sub rsp,40\n mov [rsp+24],rdi\n mov [rsp+16],rsi\n lea rdi,[rsp+16]\n call _ext\n mov rax,[rsp+24]\n add rsp,40\n ret"),
    "call_earlier_escape": (GONE, "sub sp,sp,#48\n str x30,[sp,#32]\n add x0,sp,#16\n bl _ext\n mov x9,#5\n str x9,[sp,#16]\n mov x0,#0\n bl _ext\n ldr x30,[sp,#32]\n ldr x0,[sp,#16]\n add sp,sp,#48\n ret",
                            "sub rsp,24\n lea rdi,[rsp+16]\n call _ext\n mov qword ptr [rsp+16],5\n mov edi,0\n call _ext\n mov rax,[rsp+16]\n add rsp,24\n ret"),
    "stack_argument": (GONE, "sub sp,sp,#48\n str x30,[sp,#32]\n str x0,[sp]\n bl _ext\n ldr x30,[sp,#32]\n ldr x0,[sp]\n add sp,sp,#48\n ret",
                       "sub rsp,24\n mov [rsp],rdi\n call _ext\n mov rax,[rsp]\n add rsp,24\n ret"),
    "second_stack_argument": (GONE, "sub sp,sp,#48\n str x30,[sp,#32]\n str x0,[sp]\n str x1,[sp,#8]\n bl _ext\n ldr x30,[sp,#32]\n ldr x0,[sp,#8]\n add sp,sp,#48\n ret",
                              "sub rsp,24\n mov [rsp],rdi\n mov [rsp+8],rsi\n call _ext\n mov rax,[rsp+8]\n add rsp,24\n ret"),
    "below_pointer": (GONE, "str x0,[sp,#-16]\n mov x9,x30\n bl _ext\n ldr x0,[sp,#-16]\n mov x30,x9\n ret",
                      "mov [rsp-16],rdi\n call _ext\n mov rax,[rsp-16]\n ret"),
    "caller_memory": (GONE, "str x0,[sp,#8]\n ldr x0,[sp,#8]\n ret", "mov [rsp+16],rdi\n mov rax,[rsp+16]\n ret"),
    "global": (GONE, "str x0,[x1]\n ldr x0,[x1]\n ret", "mov [rsi],rdi\n mov rax,[rsi]\n ret"),
}
# Rule 7: name: expected {register: confidence or GONE}, bodies.
SAVED = {
    "restored": ({"x19": LIKELY, "x29": LIKELY, "x30": LIKELY}, {"rbx": LIKELY, "rbp": LIKELY},
                 "stp x29,x30,[sp,#-32]!\n str x19,[sp,#16]\n mov x19,x0\n bl _ext\n mov x0,x19\n ldr x19,[sp,#16]\n ldp x29,x30,[sp],#32\n ret",
                 "push rbp\n mov rbp,rsp\n push rbx\n push rax\n mov rbx,rdi\n call _ext\n mov rax,rbx\n add rsp,8\n pop rbx\n pop rbp\n ret"),
    "restored_escape": ({"x19": LIKELY, "x29": LIKELY, "x30": LIKELY}, {"rbx": LIKELY, "rbp": LIKELY},
                        "stp x29,x30,[sp,#-48]!\n str x19,[sp,#16]\n mov x19,x0\n add x0,sp,#32\n bl _ext\n mov x0,x19\n ldr x19,[sp,#16]\n ldp x29,x30,[sp],#48\n ret",
                        "push rbp\n mov rbp,rsp\n push rbx\n push rax\n mov rbx,rdi\n lea rdi,[rbp-16]\n call _ext\n mov rax,rbx\n add rsp,8\n pop rbx\n pop rbp\n ret"),
    "slot_address_passed": ({"x19": GONE, "x29": LIKELY}, {"rbx": GONE, "rbp": LIKELY},
                            "stp x29,x30,[sp,#-32]!\n str x19,[sp,#16]\n add x0,sp,#16\n bl _ext\n ldr x19,[sp,#16]\n ldp x29,x30,[sp],#32\n ret",
                            "push rbp\n mov rbp,rsp\n push rbx\n push rax\n lea rdi,[rbp-8]\n call _ext\n add rsp,8\n pop rbx\n pop rbp\n ret"),
    "overwritten": ({"x19": GONE, "x29": SURE}, {"rbx": GONE, "rbp": SURE},
                    "stp x29,x30,[sp,#-32]!\n str x19,[sp,#16]\n rbit x19,x0\n strb w0,[sp,#17]\n ldr x19,[sp,#16]\n ldp x29,x30,[sp],#32\n ret",
                    "push rbp\n mov rbp,rsp\n push rbx\n bswap rbx\n mov [rbp-6],dil\n pop rbx\n pop rbp\n ret"),
    "frame_array": ({"x19": GONE, "x29": GONE, "x30": GONE}, {"rbx": GONE, "rbp": GONE},
                    "stp x29,x30,[sp,#-48]!\n str x19,[sp,#16]\n rbit x19,x0\n add x9,sp,#24\n str w0,[x9,x1,lsl #2]\n ldr x19,[sp,#16]\n ldp x29,x30,[sp],#48\n ret",
                    "push rbp\n mov rbp,rsp\n push rbx\n push rax\n bswap rbx\n mov [rsp+rsi*4],edi\n add rsp,8\n pop rbx\n pop rbp\n ret"),
    # The pointer went through an operation outside the model.
    "computed_pointer": ({"x19": GONE, "x29": GONE}, {"rbx": GONE, "rbp": GONE},
                         "stp x29,x30,[sp,#-48]!\n str x19,[sp,#16]\n rbit x19,x0\n add x9,sp,#24\n rev x9,x9\n str w0,[x9]\n ldr x19,[sp,#16]\n ldp x29,x30,[sp],#48\n ret",
                         "push rbp\n mov rbp,rsp\n push rbx\n push rax\n bswap rbx\n lea r9,[rsp]\n bswap r9\n mov [r9],edi\n add rsp,8\n pop rbx\n pop rbp\n ret"),
}
# Swapped slots: each register gets the other one's entry value, and says so.
SWAPPED = ("stp x19,x20,[sp,#-16]!\n rbit x19,x0\n rbit x20,x0\n ldp x20,x19,[sp],#16\n ret",
           "push rbx\n push r12\n bswap rbx\n bswap r12\n pop rbx\n pop r12\n ret")
TYPED = {
    "arm64": {
        "ldr w0,[x1]": "x0 = *(uint32_t *)(x1);", "ldrb w0,[x1,#3]": "x0 = *(uint8_t *)(x1 + 3);",
        "ldrh w0,[x1,w2,uxtw #1]": "x0 = *(uint16_t *)(x1 + (uint64_t)(uint32_t)(x2) * 2);",
        "ldrsb x0,[x1]": "x0 = (int64_t)*(int8_t *)(x1);", "ldrsb w0,[x1]": "x0 = (uint32_t)*(int8_t *)(x1);",
        "ldrsh w0,[x1,#2]": "x0 = (uint32_t)*(int16_t *)(x1 + 2);", "ldrsw x0,[x1],#4": "x0 = (int64_t)*(int32_t *)(x1);|x1 = x1 + 4;",
        "ldpsw x0,x2,[x1]": "x0 = (int64_t)*(int32_t *)(x1);|x2 = (int64_t)*(int32_t *)(x1 + 4);",
        "ldp x1,x2,[x1]": "x2 = *(uint64_t *)(x1 + 8);|x1 = *(uint64_t *)(x1);",
        "ldp x2,x1,[x1]": "x2 = *(uint64_t *)(x1);|x1 = *(uint64_t *)(x1 + 8);",
        "ldp w3,w2,[x1,#8]!": "x3 = *(uint32_t *)(x1 + 8);|x2 = *(uint32_t *)(x1 + 12);|x1 = x1 + 8;",
        "strb w0,[x1]": "*(uint8_t *)(x1) = (uint8_t)(x0);", "strh wzr,[x1]": "*(uint16_t *)(x1) = 0u;",
        "str xzr,[x1,x2]": "*(uint64_t *)(x1 + x2) = 0ull;", "str x1,[x2,#8]!": "*(uint64_t *)(x2 + 8) = x1;|x2 = x2 + 8;",
        "ldr xzr,[x1]": "(void)*(uint64_t *)(x1);",
        # Not ordinary accesses.
        "ldar x0,[x1]": None, "ldapr x0,[x1]": None, "stlr x0,[x1]": None, "ldxr x0,[x1]": None, "stxr w3,x0,[x1]": None,
        "ldadd x0,x2,[x1]": None, "ldr q0,[x1]": "memcpy(&v0, (void *)(x1), 16);", "ldr d0,[x1]": "v0 = 0; memcpy(&v0, (void *)(x1), 8);", "stp q0,q1,[x1]": "memcpy((void *)(x1), &v0, 16);|memcpy((void *)(x1 + 16), &v1, 16);", "ld1 {v0.16b},[x1]": None},
    "x86_64": {
        "mov eax,[rsi]": "rax = *(uint32_t *)(rsi);", "mov al,[rsi+3]": "rax = (rax & ~0xffull) | *(uint8_t *)(rsi + 3);",
        "mov ax,[rsi]": "rax = (rax & ~0xffffull) | *(uint16_t *)(rsi);", "movzx eax,word ptr [rsi+rdx*2]": "rax = *(uint16_t *)(rsi + rdx * 2);",
        "movsx eax,byte ptr [rsi]": "rax = (uint32_t)*(int8_t *)(rsi);", "movsx rax,word ptr [rsi]": "rax = (int64_t)*(int16_t *)(rsi);",
        "movsxd rax,dword ptr [rsi-4]": "rax = (int64_t)*(int32_t *)(rsi - 4);", "mov [rsi],ah": "*(uint8_t *)(rsi) = (uint8_t)(rax >> 8);",
        "mov dword ptr [rsi],-2": "*(uint32_t *)(rsi) = 4294967294u;", "mov qword ptr [rsi],-2": "*(uint64_t *)(rsi) = 18446744073709551614ull;",
        "mov [rsi+rdx*8+16],di": "*(uint16_t *)(rsi + rdx * 8 + 16) = (uint16_t)(rdi);",
        "add rax,[rsi]": "mem = *(uint64_t *)(rsi);|rax = rax + mem;",
        "add dword ptr [rsi],5": "mem = *(uint32_t *)(rsi);|mem = (uint32_t)(((uint32_t)(mem) + (uint32_t)(5u)));|*(uint32_t *)(rsi) = (uint32_t)(mem);",
        # Not ordinary accesses.
        "lock add dword ptr [rsi],5": None, "xchg [rsi],rax": None, "lock xadd [rsi],rax": None, "mov eax,gs:[40]": None,
        "mov eax,fs:[rsi]": None, "movups xmm0,[rsi]": "memcpy(&xmm0, (void *)(rsi), 16);", "movsd xmm0,qword ptr [rsi]": "xmm0 = 0; memcpy(&xmm0, (void *)(rsi), 8);", "mov eax,[esi]": None,
        "mov ah,[rsi]": None, "rep movsb": None, "cmpxchg [rsi],rdx": None}}


def run(*args):
    return subprocess.run([str(a) for a in args], check=True, capture_output=True, timeout=60).stdout


def assemble(tmp, arch, functions):
    head = ".p2align 2\n" if arch == "arm64" else ".intel_syntax noprefix\n"
    asm, out = tmp / "in.s", tmp / f"{arch}.dylib"
    asm.write_text(".text\n" + head + "".join(f".globl _{n}\n_{n}: {body}\n" for n, body in functions.items()))
    run("clang", "-arch", arch, *(["-march=armv8.4-a"] if arch == "arm64" else []), "-dynamiclib",
        "-undefined", "dynamic_lookup", asm, "-o", out)
    return {f["name"][1:]: f for f in json.loads(run(CLI, out, "--best-effort"))["functions"]}


def rows(function):
    s = function["semantic"]
    assert s["status"] == "partial" and s["bestEffort"]["status"] == "available", (function["name"], s["status"])
    return [l for l in s["bestEffort"]["lines"] if l["ir"] != "variable"]


def show(lines):
    return "\n".join(f"{l['address']} {l['confidence']:10} {l['text']}" for l in lines)


def claim(line):
    """What the line says about the loaded value, in text and data alike."""
    stack = line.get("stack", {})
    assert ("stored at" in line["text"]) == ("storedAt" in stack), line
    assert ("inferred */" in line["text"]) == (stack.get("confidence") == LIKELY), line
    return stack.get("confidence") if "storedAt" in stack else GONE


def load(lines, register):
    found = [l for l in lines if l["ir"] == "memory.load" and l["text"].strip().startswith(register + " = ")]
    assert found, (register, show(lines))
    return found[-1]


# An operation outside the model keeps every function in the best-effort pass.
PARTIAL = {"arm64": "rbit x15,x15\n ", "x86_64": "bswap r11\n "}

with tempfile.TemporaryDirectory(prefix="ghost-memory-") as folder:
    tmp = Path(folder)
    checked = 0
    for column, arch in enumerate(("arm64", "x86_64")):
        result = ("x0", "rax")[column]
        found = assemble(tmp, arch, {n: PARTIAL[arch] + case[1 + column] for n, case in SLOTS.items()})
        for name, case in SLOTS.items():
            lines = rows(found[name])
            line = load(lines, result)
            assert claim(line) == case[0], (arch, name, claim(line), show(lines))
            # The stored value is no better than its slot, and a plain load of a
            # known address is exact even though the value is not known.
            order = {"modeled": 0, "inferred": 1, "unverified": 2}
            assert order[line["confidence"]] >= order[case[0] or "modeled"], (arch, name, show(lines))
            checked += 1
        assert load(rows(found["global"]), result)["confidence"] == "modeled"
        assert load(rows(found["narrower"]), result)["confidence"] == "modeled"

        found = assemble(tmp, arch, {n: PARTIAL[arch] + case[2 + column] for n, case in SAVED.items()} |
                         {"swapped": PARTIAL[arch] + SWAPPED[column]})
        for name, case in SAVED.items():
            lines = rows(found[name])
            for register, expected in case[column].items():
                line = load(lines, register)
                assert claim(line) == expected, (arch, name, register, claim(line), show(lines))
                assert (f"entry value of {register}," in line["text"]) == (expected is not GONE), (arch, name, line)
                checked += 1
        for register, other in ((("x19", "x20"), ("x20", "x19")), (("rbx", "r12"), ("r12", "rbx")))[column]:
            line = load(rows(found["swapped"]), register)
            assert f"entry value of {other}," in line["text"] and line["stack"]["value"] == "in_" + other, line
            checked += 1

        # Unknown results stay unknown after a trip through memory.
        spill = ("sub sp,sp,#32\n rbit x9,x0\n str x9,[sp,#8]\n ldr x0,[sp,#8]\n add sp,sp,#32\n ret",
                 "sub rsp,24\n bswap rdi\n mov [rsp+8],rdi\n mov rax,[rsp+8]\n add rsp,24\n ret")[column]
        lines = rows(assemble(tmp, arch, {"spill": spill})["spill"])
        assert claim(load(lines, result)) == SURE and load(lines, result)["confidence"] == "unverified", show(lines)

        cases = {f"t{n}": key for n, key in enumerate(TYPED[arch])}
        end = {"arm64": "\n mov x5,#1\n ret", "x86_64": "\n mov r10d,1\n ret"}[arch]
        found = assemble(tmp, arch, {n: PARTIAL[arch] + key + end for n, key in cases.items()})
        for n, key in cases.items():
            lines = rows(found[n])
            instruction = sorted({int(l["address"], 16) for l in lines})[1]
            own = [l for l in lines if int(l["address"], 16) == instruction]
            text = "|".join(re.sub(r" ?/\*.*?\*/", "", l["text"]).strip() for l in own)
            if TYPED[arch][key] is None:
                assert not any(l["ir"].startswith("memory.") for l in own) and "__" in text, (key, text)
            else:
                assert text == TYPED[arch][key] and all(l["confidence"] == "modeled" for l in own), (key, text)
            checked += 1

    # Microsoft x64: 32 bytes above the stack pointer belong to the callee.
    asm, obj = tmp / "ms.s", tmp / "ms.obj"
    asm.write_text(""".text
.intel_syntax noprefix
.globl shadow, above, argument
shadow: sub rsp,72
 mov [rsp+24],rcx
 call ext
 mov rax,[rsp+24]
 add rsp,72
 ret
argument: sub rsp,72
 mov [rsp+32],rcx
 call ext
 mov rax,[rsp+32]
 add rsp,72
 ret
above: sub rsp,72
 mov [rsp+48],rcx
 call ext
 mov rax,[rsp+48]
 add rsp,72
 ret
ext: ret
""")
    run("clang", "-target", "x86_64-apple-macos14", "-c", asm, "-o", obj)
    report = json.loads(run(CLI, obj, "--best-effort"))
    code = bytes.fromhex("".join(i["bytes"] for i in report["instructions"]))
    # The object has no relocated bytes except calls to its own local function.
    listing = subprocess.run(["nm", obj], check=True, capture_output=True, text=True).stdout
    symbols = {l.split()[2]: int(l.split()[0], 16) for l in listing.splitlines() if len(l.split()) == 3}
    patched = bytearray(code)
    for i in report["instructions"]:
        if i["mnemonic"] == "call":
            at = int(i["address"], 16)
            struct.pack_into("<i", patched, at + 1, symbols["ext"] - at - 5)
    from pe_fixture import synthetic_pe
    for name, expected in (("shadow", GONE), ("argument", GONE), ("above", LIKELY)):
        image = bytearray(synthetic_pe(True))
        image[512:512 + len(patched)] = patched
        struct.pack_into("<IIII", image, 152 + 240 + 8, len(patched), 0x1000, 512, 512)
        struct.pack_into("<I", image, 152 + 16, 0x1000 + symbols[name])
        (tmp / "in.exe").write_bytes(image)
        functions = json.loads(run(CLI, tmp / "in.exe", "--best-effort"))["functions"]
        function = next(f for f in functions if int(f["address"], 16) & 0xfff == symbols[name])
        assert function["semantic"]["bestEffort"]["convention"] == "Microsoft x64"
        lines = rows(function)
        assert claim(load(lines, "rax")) == expected, (name, show(lines))
        checked += 1
print(f"PASS typed memory accesses and stack slot reuse: {checked} hand-written expectations on both architectures")
