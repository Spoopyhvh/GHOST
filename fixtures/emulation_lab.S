// Self-authored, closed arithmetic fixture. Takes two integers and one scratch pointer.
.text
.globl _ghost_lab_sum
_ghost_lab_sum:
#if defined(__arm64__)
    sub sp, sp, #16
    add x0, x0, x1
    str x0, [sp, #8]
    ldr x3, [sp, #8]
    add x0, x3, x3, lsl #1
    str x0, [x2]
    ldr x0, [x2]
    add sp, sp, #16
    ret
#else
    .intel_syntax noprefix
    sub rsp, 16
    lea rax, [rdi + rsi]
    mov [rsp], rax
    mov rcx, [rsp]
    lea rax, [rcx + rcx * 2]
    mov [rdx], rax
    mov rax, [rdx]
    add rsp, 16
    ret
#endif
