// Benign standalone fixtures for register widths, comparison and wraparound.
#if defined(__x86_64__)
.intel_syntax noprefix
#endif
.text
.globl _wide_wrap
_wide_wrap:
#if defined(__aarch64__)
    mul x0, x0, x1
    add x0, x0, #1
#else
    mov rax, rdi
    imul rax, rsi
    add rax, 1
#endif
    ret

.globl _wide_mixed
_wide_mixed:
#if defined(__aarch64__)
    mov w8, w0
    lsl x0, x8, #32
    add x0, x0, x1
#else
    mov eax, edi
    shl rax, 32
    add rax, rsi
#endif
    ret

.globl _wide_signed
_wide_signed:
#if defined(__aarch64__)
    cmp x0, x1
    b.lt 1f
    mov x2, #9
    b 2f
1:  mov x2, #7
2:  add x0, x0, x2
#else
    mov rax, rdi
    cmp rdi, rsi
    jl 1f
    mov rdx, 9
    jmp 2f
1:  mov rdx, 7
2:  add rax, rdx
#endif
    ret

.globl _wide_unsigned
_wide_unsigned:
#if defined(__aarch64__)
    cmp x0, x1
    b.hi 1f
    mov x0, #9
    ret
1:  mov x0, #7
#else
    cmp rdi, rsi
    ja 1f
    mov rax, 9
    ret
1:  mov rax, 7
#endif
    ret

.globl _wide_shift
_wide_shift:
#if defined(__aarch64__)
    asr x0, x0, #63
#else
    mov rax, rdi
    sar rax, 63
#endif
    ret

.globl _wide_constant
_wide_constant:
#if defined(__aarch64__)
    mov x0, #0xdef
    movk x0, #0x89ab, lsl #32
    movk x0, #0xfedc, lsl #48
#else
    movabs rax, 0xfedc89ab00000def
#endif
    ret

.globl _wide_address
_wide_address:
#if defined(__aarch64__)
    lsl x1, x1, #3
    add x0, x0, x1
    sub x0, x0, #5
#else
    lea rax, [rdi + 8*rsi - 5]
#endif
    ret

.globl _wide_narrowflags
_wide_narrowflags:
#if defined(__aarch64__)
    lsl x2, x0, #32
    cmp w0, w1
    b.lt 1f
    add x0, x2, #9
    ret
1:  add x0, x2, #7
#else
    mov rax, rdi
    shl rax, 32
    cmp edi, esi
    jl 1f
    add rax, 9
    ret
1:  add rax, 7
#endif
    ret

.globl _wide_ambiguous
_wide_ambiguous:
#if defined(__aarch64__)
    cbz w0, 1f
    cmp x0, x1
    b 2f
1:  cmp w0, w1
2:  b.lt 3f
    mov x0, #9
    ret
3:  mov x0, #7
#else
    cmp edi, 0
    je 1f
    cmp rdi, rsi
    jmp 2f
1:  cmp edi, esi
2:  jl 3f
    mov rax, 9
    ret
3:  mov rax, 7
#endif
    ret
