// Tiny functions with known C contracts. Names and bodies are also checked by tests/semantics.py.
#if defined(__x86_64__)
.intel_syntax noprefix
#endif
.text
.p2align 2
.globl _choose
_choose:
#if defined(__aarch64__)
    cbz w0, 1f
    mov w2, #19
    b 2f
1:  mov w2, #7
2:  add w0, w2, w1
    ret
#else
    cmp edi, 0
    je 1f
    mov eax, 19
    jmp 2f
1:  mov eax, 7
2:  ret
#endif
.globl _countsum
_countsum:
#if defined(__aarch64__)
    mov w1, #0
1:  cbz w0, 2f
    add w1, w1, w0
    sub w0, w0, #1
    b 1b
2:  mov w0, w1
    ret
#else
    mov eax, edi
    ret
#endif
.globl _classify
_classify:
#if defined(__aarch64__)
    cmp w0, w1
    b.lt 1f
    mov w0, #3
    ret
1:  cmp w0, #0
    b.lt 2f
    mov w0, #5
    ret
2:  mov w0, #9
    ret
#else
    cmp edi, esi
    jl 1f
    mov eax, 3
    ret
1:  mov eax, 5
    ret
#endif
