// These routines operate only on scalar values in ABI argument registers.
#if defined(__x86_64__)
.intel_syntax noprefix
#endif
.text
.p2align 2
.globl _audit_mix
_audit_mix:
#if defined(__aarch64__)
    orr w0, w0, #0x80000000
    lsr x0, x0, #3
#else
    mov rax, rdi
    or eax, 0x80000000
    shr rax, 3
#endif
    ret

.globl _audit_flag_clobber
_audit_flag_clobber:
#if defined(__aarch64__)
    cmp x0, #0
    subs x0, x0, #1
    b.eq 1f
#else
    cmp rdi, 0
    mov rax, rdi
    shl rax, 1
    je 1f
#endif
    ret
1:
#if defined(__aarch64__)
    mov x0, #7
#else
    mov eax, 7
#endif
    ret

#if defined(__aarch64__)
.globl _audit_shifted_add
_audit_shifted_add:
    add x0, x0, x1, lsl #3
    ret
#endif

.globl _audit_unsupported
_audit_unsupported:
#if defined(__aarch64__)
    add x0, x0, x1, asr #3
#else
    mov rax, rdi
    rol rax, 3
#endif
    ret

.globl _audit_conditional_write
_audit_conditional_write:
#if defined(__aarch64__)
    cmp x0, x1
    csel x0, x0, x1, lt
#else
    mov rax, rdi
    cmp rdi, rsi
    setb al
#endif
    ret

#if defined(__x86_64__)
.globl _audit_zero_shift
_audit_zero_shift:
    cmp edi, 0
    mov rax, rdi
    shl rax, 64
    sar rax, 128
    shr rax, 0
    je 1f
    sub rax, 1
    ret
1:  mov eax, 7
    ret
#endif
