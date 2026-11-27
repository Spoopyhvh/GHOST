// Scalar functions with no imported symbols, nonlocal memory or host calls.
#if defined(__x86_64__)
.intel_syntax noprefix
#endif
.text
.p2align 2
.globl _held_carry
_held_carry:
#if defined(__aarch64__)
    adds x8, x0, x1
    b.lo 1f
    eor x0, x8, x0
#else
    mov rax, rdi
    add rax, rsi
    jae 1f
    xor rax, rdi
#endif
    ret
1:
#if defined(__aarch64__)
    mov x0, x8
#endif
    ret

.globl _held_signed
_held_signed:
#if defined(__aarch64__)
    adds x8, x0, x1
    csel x0, x0, x1, lt
#else
    mov r8, rdi
    mov rax, rsi
    add r8, rsi
    cmovl rax, rdi
#endif
    ret

.globl _held_mixed_flags
_held_mixed_flags:
#if defined(__aarch64__)
    cmp w0, w1
    csel x0, x0, x1, hi
#else
    mov rax, rsi
    cmp edi, esi
    cmova rax, rdi
#endif
    ret

.globl _held_register_byte
_held_register_byte:
#if defined(__aarch64__)
    tbnz x1, #44, 1f
    orr x0, x0, #0xff
1:  ret
#else
    mov rax, rdi
    cmp rdi, rsi
    setb al
    or al, 0x80
    ret
#endif

.globl _held_stack_phi
_held_stack_phi:
#if defined(__aarch64__)
    sub sp, sp, #16
    str x0, [sp]
    cbz w2, 1f
    str w1, [sp, #4]
1:
    ldr x0, [sp]
    add sp, sp, #16
#else
    push rbp
    mov rbp, rsp
    mov qword ptr [rbp - 8], rdi
    test edx, edx
    je 1f
    mov dword ptr [rbp - 4], esi
1:
    mov rax, qword ptr [rbp - 8]
    pop rbp
#endif
    ret

.globl _held_splice
_held_splice:
#if defined(__aarch64__)
    sub sp, sp, #16
    str x0, [sp]
    str w1, [sp, #4]
    ldr x0, [sp]
    add sp, sp, #16
#else
    push rbp
    mov rbp, rsp
    mov qword ptr [rbp - 8], rdi
    mov dword ptr [rbp - 4], esi
    mov rax, qword ptr [rbp - 8]
    pop rbp
#endif
    ret

.globl _held_splice_changed
_held_splice_changed:
#if defined(__aarch64__)
    sub sp, sp, #16
    str x0, [sp]
    str w1, [sp]
    ldr x0, [sp]
    add sp, sp, #16
#else
    push rbp
    mov rbp, rsp
    mov qword ptr [rbp - 8], rdi
    mov dword ptr [rbp - 8], esi
    mov rax, qword ptr [rbp - 8]
    pop rbp
#endif
    ret

.globl _held_uninitialized
_held_uninitialized:
#if defined(__aarch64__)
    sub sp, sp, #16
    str w0, [sp, #4]
    ldr x0, [sp]
    add sp, sp, #16
#else
    push rbp
    mov rbp, rsp
    mov dword ptr [rbp - 4], edi
    mov rax, qword ptr [rbp - 8]
    pop rbp
#endif
    ret
